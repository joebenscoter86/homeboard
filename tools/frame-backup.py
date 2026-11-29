#!/usr/bin/env python3
"""Read-only, verified firmware backup of the frame over ADB (USB).

    python3 tools/frame-backup.py --out ~/homeboard-backups/ssa-<YYYYMMDD>

Regions: a `head` region (rknand0 from byte 0 up to the first partition) plus every
rknand0pN partition except `userdata`. Each is streamed with `su 0 dd`, hashed while
streaming, hashed on the device, and hashed again from the .gz read back off disk.
Writes <node>.img.gz per region and manifest.json, in a new owner-only (0700)
directory. Nothing is ever written to the device. Never calls getprop, so no serials or MACs reach the screen.
A partition label from the device is kept only if it matches [A-Za-z0-9_.-]{1,64}; any other label
(escape sequences, say) is replaced by the node name before it is printed or saved.

Refuses an output path inside a Claude worktree (.claude/worktrees/) unless --allow-worktree,
because a worktree can be cleaned up and take the only verified backup with it.

Exit codes: 0 verified, 1 a check failed (the message names the region),
2 output dir exists or is inside a Claude worktree.
"""
import argparse
import gzip
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys

SECTOR = 512
CC_BLOCK = 4096
READ_SIZE = 1 << 20
LABEL = re.compile(r"[A-Za-z0-9_.-]{1,64}")


class BackupError(Exception):
    pass


class Adb:
    def __init__(self, adb_cmd):
        self.base = shlex.split(adb_cmd)

    def shell(self, command):
        """Run one shell command string on the device; return stdout text."""
        r = subprocess.run(self.base + ["shell", command], capture_output=True, text=True)
        if r.returncode != 0:
            raise BackupError("adb shell %r failed (exit %d): %s" % (command, r.returncode, r.stderr.strip()))
        return r.stdout

    def stream(self, command):
        return subprocess.Popen(self.base + ["exec-out", command], stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def parse_hash(text, what):
    m = re.match(r"\s*([0-9a-fA-F]{64})\b", text)
    if not m:
        raise BackupError("%s: unreadable sha256sum output %r" % (what, text.strip()[:80]))
    return m.group(1).lower()


def safe_label(label, node):
    """The device's partition label if it is plain ([A-Za-z0-9_.-]{1,64}), else the node name.

    The label is printed and written to the manifest, and a hostile image could make it a terminal
    escape sequence. The node name is ours (rknand0p<digits>)."""
    if isinstance(label, str) and LABEL.fullmatch(label):
        return label
    return node


def discover(adb):
    """Return the region list: dicts with name, node, bytes."""
    # Root first, before anything else touches the device. The output is never echoed.
    if not re.search(r"\buid=0\b", adb.shell("su 0 id")):
        raise BackupError("su 0 did not give root (expected uid=0)")

    by_name = {}
    # Trailing slash: if by-name is itself a symlink to a directory, still list its entries.
    for m in re.finditer(r"(\S+)\s+->\s+/dev/block/(rknand0p\d+)\s*$", adb.shell("ls -l /dev/block/by-name/"), re.M):
        by_name[m.group(2)] = safe_label(m.group(1), m.group(2))
    if "userdata" not in by_name.values():
        raise BackupError("no userdata entry in /dev/block/by-name; refusing to guess which partition is the 26 GB one")

    parts = []
    for m in re.finditer(r"^\s*\d+\s+\d+\s+(\d+)\s+rknand0p(\d+)\s*$", adb.shell("cat /proc/partitions"), re.M):
        parts.append((int(m.group(2)), int(m.group(1)) * 1024))
    parts.sort()
    if not parts:
        raise BackupError("no rknand0pN rows in /proc/partitions")

    first = "rknand0p%d" % parts[0][0]
    start = adb.shell("cat /sys/class/block/%s/start" % first).strip()
    if not start.isdigit() or int(start) == 0:
        raise BackupError("unreadable start sector for %s: %r" % (first, start))

    regions = [{"name": "head", "node": "rknand0", "bytes": int(start) * SECTOR}]
    for n, size in parts:
        node = "rknand0p%d" % n
        name = by_name.get(node, node)
        if name != "userdata":
            regions.append({"name": name, "node": node, "bytes": size})
    return regions


def device_hash(adb, region):
    node = region["node"]
    if node == "rknand0":
        cmd = "su 0 sh -c 'dd if=/dev/block/rknand0 bs=%d count=%d 2>/dev/null | sha256sum'" % (
            SECTOR, region["bytes"] // SECTOR)
    else:
        cmd = "su 0 sha256sum /dev/block/%s" % node
    return parse_hash(adb.shell(cmd), region["name"])


def sha256_gz(path):
    h = hashlib.sha256()
    with gzip.open(path, "rb") as f:
        for block in iter(lambda: f.read(READ_SIZE), b""):
            h.update(block)
    return h.hexdigest()


def capture(adb, region, path, block_size, chunk_blocks):
    """Stream one region into path (.gz). Fills in sha256 and cc_blocks."""
    name, node, total = region["name"], region["node"], region["bytes"]
    mib = 1 << 20
    chunk_bytes = block_size * chunk_blocks
    h = hashlib.sha256()
    cc_blocks = 0
    pending = b""
    cc = b"\xcc" * CC_BLOCK
    done = 0
    with gzip.open(path, "wb", compresslevel=6) as out:
        k = 0
        while done < total:
            expected = min(chunk_bytes, total - done)
            blocks = -(-expected // block_size)  # whole blocks covering the bytes still needed
            limit = blocks * block_size
            proc = adb.stream("su 0 dd if=/dev/block/%s bs=%d skip=%d count=%d 2>/dev/null"
                              % (node, block_size, k * chunk_blocks, blocks))
            got = received = 0
            while True:
                data = proc.stdout.read(READ_SIZE)
                if not data:
                    break
                received += len(data)
                if received > limit:
                    proc.kill()
                    raise BackupError("%s (%s): chunk %d too long, more than the %d bytes asked for"
                                      % (name, node, k, limit))
                data = data[: expected - got]  # the last block may extend past the region end
                got += len(data)
                h.update(data)
                out.write(data)
                pending += data
                end = len(pending) - len(pending) % CC_BLOCK
                for i in range(0, end, CC_BLOCK):
                    if pending[i:i + CC_BLOCK] == cc:
                        cc_blocks += 1
                pending = pending[end:]
            proc.stdout.close()
            err = proc.stderr.read().decode(errors="replace").strip()
            proc.stderr.close()
            rc = proc.wait()
            if got != expected:
                raise BackupError("%s (%s): short chunk %d, got %d of %d bytes%s"
                                  % (name, node, k, got, expected, " (%s)" % err if err else ""))
            if rc != 0:
                raise BackupError("%s (%s): adb exec-out exited %d on chunk %d" % (name, node, rc, k))
            done += got
            k += 1
            print("  %s: %d/%d MiB" % (name, done // mib, total // mib), flush=True)
    region["sha256"] = h.hexdigest()
    region["cc_blocks"] = cc_blocks


def verify(adb, region, path):
    name = region["name"]
    print("  %s: hashing on device..." % name, flush=True)
    region["device_sha256"] = device_hash(adb, region)
    region["gz_sha256"] = sha256_gz(path)
    if region["sha256"] != region["device_sha256"]:
        raise BackupError("%s: stream hash differs from the on-device hash" % name)
    if region["sha256"] != region["gz_sha256"]:
        raise BackupError("%s: stream hash differs from the gzip read back from disk" % name)
    if region["cc_blocks"] != 0:
        raise BackupError("%s: %d aligned 4 KiB block(s) of 0xCC (a known bad-read pattern)" % (name, region["cc_blocks"]))


def write_manifest(out_dir, regions, status):
    with open(os.path.join(out_dir, "manifest.json"), "w") as f:
        json.dump({"verified": status, "regions": regions}, f, indent=2)
        f.write("\n")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True, help="new directory for the backup (must not exist)")
    ap.add_argument("--adb", default="adb", help="adb command (default: adb)")
    ap.add_argument("--block-size", type=int, default=1048576, help=argparse.SUPPRESS)  # tests only
    ap.add_argument("--chunk-blocks", type=int, default=64, help=argparse.SUPPRESS)  # tests only
    ap.add_argument("--allow-worktree", action="store_true",
                    help="allow --out inside a Claude worktree (.claude/worktrees/)")
    args = ap.parse_args(argv)

    if os.path.exists(args.out):
        print("refusing to write into existing %s" % args.out, file=sys.stderr)
        return 2
    out_abs = os.path.abspath(args.out)
    print("Writing backup to %s" % out_abs, flush=True)
    if "/.claude/worktrees/" in out_abs and not args.allow_worktree:
        print("WARNING: this is inside a Claude worktree; the backup may be deleted with it. "
              "Use a directory outside any git checkout, such as ~/homeboard-backups/ssa-<YYYYMMDD>",
              file=sys.stderr)
        return 2

    adb = Adb(args.adb)
    try:
        regions = discover(adb)
    except BackupError as e:
        print("FAILED: %s" % e, file=sys.stderr)
        return 1

    # Owner only: the dumps are the whole firmware. makedirs' mode can only lose bits to the umask.
    os.makedirs(args.out, mode=0o700)
    try:
        for region in regions:
            path = os.path.join(args.out, region["node"] + ".img.gz")
            print("backing up %s (%s), %d bytes" % (region["name"], region["node"], region["bytes"]), flush=True)
            capture(adb, region, path, args.block_size, args.chunk_blocks)
            verify(adb, region, path)
    except BackupError as e:
        write_manifest(args.out, regions, False)
        print("FAILED: %s" % e, file=sys.stderr)
        return 1
    write_manifest(args.out, regions, True)
    print("BACKUP VERIFIED %d regions %d bytes" % (len(regions), sum(r["bytes"] for r in regions)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
