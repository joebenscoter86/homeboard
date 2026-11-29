#!/usr/bin/env python3
"""Test double for `adb`, serving a tiny deterministic SSA-style frame.

Layout (512-byte sectors in /sys, KiB blocks in /proc/partitions):
  head  rknand0    bytes 0 .. first partition start (16 sectors = 8 KiB)
  p1    boot       24 KiB
  p2    system     40 KiB
  p3    userdata   64 KiB (must never be read)

Fault injection, all through environment variables:
  FAKE_ADB_CC_NODE=<node>       a 4 KiB block of 0xCC sits inside that node's data
  FAKE_ADB_SHORT_NODE=<node>    dd returns one byte too few for that node
  FAKE_ADB_BAD_HASH_NODE=<node> the on-device sha256 for that node is wrong
  FAKE_ADB_FIRST_START=<sectors> first partition start, i.e. the head size (default 16)
  FAKE_ADB_NON_ROOT=1           `su 0 id` reports a non-root uid
  FAKE_ADB_NO_USERDATA=1        by-name has no userdata entry
  FAKE_ADB_LABEL_NODE=<node>    by-name gives that node the label in FAKE_ADB_LABEL instead
  FAKE_ADB_LOG=<file>           append every command line, to see what was run
"""
import hashlib
import os
import re
import sys

PARTS = [  # (node, name, size in KiB)
    ("rknand0p1", "boot", 24),
    ("rknand0p2", "system", 40),
    ("rknand0p3", "userdata", 64),
]
FIRST_START_SECTORS = int(os.environ.get("FAKE_ADB_FIRST_START", "16"))


def node_size(node):
    if node == "rknand0":
        return 1 << 30  # whole disk; only the head is ever asked for
    return dict((n, k) for n, _, k in PARTS)[node] * 1024


def node_bytes(node, offset, length):
    seed = sum(node.encode())
    data = bytearray(
        ((seed + i * 7 + (i >> 8)) & 0xFF) for i in range(offset, offset + length)
    )
    if os.environ.get("FAKE_ADB_CC_NODE") == node:
        lo, hi = max(offset, 4096), min(offset + length, 8192)
        for i in range(lo, hi):
            data[i - offset] = 0xCC
    return bytes(data)


def read_dd(node, bs, skip, count):
    size = node_size(node)
    start = skip * bs
    n = max(0, min(count * bs, size - start))
    data = node_bytes(node, start, n)
    if os.environ.get("FAKE_ADB_SHORT_NODE") == node and n > 0:
        data = data[:-1]
    return data


def device_hash(node, data_len=None):
    if data_len is None:
        data_len = node_size(node)
    digest = hashlib.sha256(node_bytes(node, 0, data_len)).hexdigest()
    if os.environ.get("FAKE_ADB_BAD_HASH_NODE") == node:
        digest = "0" * 64
    return digest


def out(text):
    sys.stdout.write(text)
    sys.stdout.flush()


def main(argv):
    log = os.environ.get("FAKE_ADB_LOG")
    if log:
        with open(log, "a") as f:
            f.write(" ".join(argv) + "\n")
    if len(argv) != 2 or argv[0] not in ("shell", "exec-out"):
        sys.stderr.write("fake adb: unsupported %r\n" % (argv,))
        return 1
    kind, cmd = argv

    if cmd == "cat /proc/partitions":
        out("major minor  #blocks  name\n\n 179        0   31457280 rknand0\n")
        for i, (node, _, kib) in enumerate(PARTS, 1):
            out(" 179 %8d %9d %s\n" % (i, kib, node))
        return 0

    if cmd == "su 0 id":
        if os.environ.get("FAKE_ADB_NON_ROOT"):
            out("uid=2000(shell) gid=2000(shell) groups=2000(shell)\n")
        else:
            out("uid=0(root) gid=0(root) groups=0(root)\n")
        return 0

    if cmd == "ls -l /dev/block/by-name/":
        for node, name, _ in PARTS:
            if name == "userdata" and os.environ.get("FAKE_ADB_NO_USERDATA"):
                continue
            if os.environ.get("FAKE_ADB_LABEL_NODE") == node:
                name = os.environ.get("FAKE_ADB_LABEL", "")
            out("lrwxrwxrwx 1 root root 20 1970-01-01 00:00 %s -> /dev/block/%s\n" % (name, node))
        return 0

    m = re.fullmatch(r"cat /sys/class/block/(rknand0p1)/start", cmd)
    if m:
        out("%d\n" % FIRST_START_SECTORS)
        return 0

    m = re.fullmatch(r"su 0 dd if=/dev/block/(\w+) bs=(\d+) skip=(\d+) count=(\d+) 2>/dev/null", cmd)
    if m and kind == "exec-out":
        node, bs, skip, count = m.group(1), *map(int, m.groups()[1:])
        sys.stdout.buffer.write(read_dd(node, bs, skip, count))
        sys.stdout.buffer.flush()
        return 0

    m = re.fullmatch(r"su 0 sha256sum /dev/block/(\w+)", cmd)
    if m:
        out("%s  /dev/block/%s\n" % (device_hash(m.group(1)), m.group(1)))
        return 0

    m = re.fullmatch(
        r"su 0 sh -c 'dd if=/dev/block/(\w+) bs=512 count=(\d+) 2>/dev/null \| sha256sum'", cmd
    )
    if m:
        node, sectors = m.group(1), int(m.group(2))
        out("%s  -\n" % device_hash(node, sectors * 512))
        return 0

    sys.stderr.write("fake adb: unsupported command %r\n" % cmd)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
