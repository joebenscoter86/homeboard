import gzip
import hashlib
import importlib.util
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
TOOL = os.path.join(HERE, "frame-backup.py")
FAKE = os.path.join(HERE, "fake_adb.py")


def load_tool():
    spec = importlib.util.spec_from_file_location("frame_backup", TOOL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class FrameBackupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.out = os.path.join(self.tmp, "ssa-test")
        self.log = os.path.join(self.tmp, "adb.log")

    def run_tool(self, out=None, extra=(), **env):
        full_env = dict(os.environ, FAKE_ADB_LOG=self.log)
        full_env.update(env)
        return subprocess.run(
            [
                sys.executable, TOOL,
                "--out", out or self.out,
                "--adb", "%s %s" % (sys.executable, FAKE),
                # tiny chunks so the chunk math is exercised on KiB-sized fakes
                "--block-size", "4096", "--chunk-blocks", "2",
            ] + list(extra),
            capture_output=True, text=True, env=full_env,
        )

    def manifest(self):
        with open(os.path.join(self.out, "manifest.json")) as f:
            return json.load(f)

    def test_verified_backup_passes(self):
        r = self.run_tool()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        m = self.manifest()
        self.assertEqual(len(m["regions"]), 3)  # head, boot, system
        for reg in m["regions"]:
            self.assertEqual(reg["sha256"], reg["device_sha256"])
            self.assertEqual(reg["sha256"], reg["gz_sha256"])
            self.assertEqual(reg["cc_blocks"], 0)
            path = os.path.join(self.out, reg["node"] + ".img.gz")
            with gzip.open(path, "rb") as f:
                data = f.read()
            self.assertEqual(len(data), reg["bytes"])
            self.assertEqual(hashlib.sha256(data).hexdigest(), reg["sha256"])
        total = sum(reg["bytes"] for reg in m["regions"])
        self.assertIn("BACKUP VERIFIED 3 regions %d bytes" % total, r.stdout)

    def test_dump_dir_is_private(self):
        # The dumps hold the whole system image; only the owner may read the directory.
        r = self.run_tool()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(stat.S_IMODE(os.stat(self.out).st_mode), 0o700)

    def test_dump_dir_is_private_under_a_loose_umask(self):
        old = os.umask(0)
        try:
            r = self.run_tool()
        finally:
            os.umask(old)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(stat.S_IMODE(os.stat(self.out).st_mode), 0o700)

    def test_head_captured_and_userdata_skipped(self):
        r = self.run_tool()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        regions = self.manifest()["regions"]
        self.assertEqual([x["name"] for x in regions], ["head", "boot", "system"])
        self.assertEqual([x["node"] for x in regions], ["rknand0", "rknand0p1", "rknand0p2"])
        self.assertEqual(regions[0]["bytes"], 16 * 512)
        self.assertEqual([x["bytes"] for x in regions[1:]], [24 * 1024, 40 * 1024])
        with open(self.log) as f:
            self.assertNotIn("rknand0p3", f.read())  # userdata never touched
        self.assertFalse(os.path.exists(os.path.join(self.out, "rknand0p3.img.gz")))

    def test_long_head_is_bounded_to_its_own_bytes(self):
        # 20 sectors = 10240 bytes = 2.5 blocks = 1.25 chunks; the fake disk is 1 GiB
        # and dd on it never stops early, so an unbounded count over-reads.
        r = self.run_tool(FAKE_ADB_FIRST_START="20")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        head = self.manifest()["regions"][0]
        self.assertEqual(head["bytes"], 20 * 512)
        with gzip.open(os.path.join(self.out, "rknand0.img.gz"), "rb") as f:
            self.assertEqual(len(f.read()), 20 * 512)

    def test_no_userdata_entry_fails_closed(self):
        r = self.run_tool(FAKE_ADB_NO_USERDATA="1")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("userdata", r.stdout + r.stderr)
        self.assertNotIn("BACKUP VERIFIED", r.stdout)
        with open(self.log) as f:
            self.assertNotIn("dd if=", f.read())  # nothing was streamed

    def test_short_chunk_fails(self):
        r = self.run_tool(FAKE_ADB_SHORT_NODE="rknand0p2")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("system", r.stdout + r.stderr)
        self.assertNotIn("BACKUP VERIFIED", r.stdout)

    def test_cc_block_fails(self):
        r = self.run_tool(FAKE_ADB_CC_NODE="rknand0p1")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("boot", r.stdout + r.stderr)
        self.assertNotIn("BACKUP VERIFIED", r.stdout)

    def test_hash_mismatch_fails(self):
        r = self.run_tool(FAKE_ADB_BAD_HASH_NODE="rknand0p1")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("boot", r.stdout + r.stderr)
        self.assertNotIn("BACKUP VERIFIED", r.stdout)

    def test_refuses_existing_dir(self):
        os.mkdir(self.out)
        r = self.run_tool()
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertEqual(os.listdir(self.out), [])
        self.assertNotIn("BACKUP VERIFIED", r.stdout)

    def test_refuses_path_inside_claude_worktree(self):
        out = os.path.join(self.tmp, ".claude", "worktrees", "wt", "backups", "ssa-test")
        r = self.run_tool(out=out)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertIn("WARNING: this is inside a Claude worktree", r.stdout + r.stderr)
        self.assertFalse(os.path.exists(out))
        self.assertFalse(os.path.exists(self.log))  # adb never called

    def test_allow_worktree_proceeds(self):
        out = os.path.join(self.tmp, ".claude", "worktrees", "wt", "backups", "ssa-test")
        r = self.run_tool(out=out, extra=["--allow-worktree"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("BACKUP VERIFIED", r.stdout)

    def test_prints_absolute_output_path_first(self):
        r = self.run_tool()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(r.stdout.splitlines()[0], "Writing backup to %s" % os.path.abspath(self.out))

    def test_non_root_fails_before_any_dd(self):
        r = self.run_tool(FAKE_ADB_NON_ROOT="1")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("FAILED: su 0 did not give root (expected uid=0)", r.stdout + r.stderr)
        self.assertNotIn("uid=2000", r.stdout + r.stderr)  # the id output is not echoed
        self.assertNotIn("BACKUP VERIFIED", r.stdout)
        with open(self.log) as f:
            log = f.read()
        self.assertNotIn("dd if=", log)
        self.assertEqual(log.splitlines()[0], "shell su 0 id")  # root check ran first

    def test_hostile_label_is_replaced_by_the_node_name(self):
        # A label is device text; an escape sequence in it must not reach the screen or manifest.
        label = "\x1b]0;owned\x07\x1b[2J" + "boot"
        r = self.run_tool(FAKE_ADB_LABEL_NODE="rknand0p1", FAKE_ADB_LABEL=label)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn("\x1b", r.stdout + r.stderr)
        self.assertNotIn("owned", r.stdout + r.stderr)
        with open(os.path.join(self.out, "manifest.json")) as f:
            raw = f.read()
        self.assertNotIn("owned", raw)
        self.assertNotIn("\\u001b", raw)
        regions = self.manifest()["regions"]
        self.assertEqual([x["name"] for x in regions], ["head", "rknand0p1", "system"])
        self.assertIn("backing up rknand0p1 (rknand0p1)", r.stdout)

    def test_overlong_label_is_replaced_by_the_node_name(self):
        r = self.run_tool(FAKE_ADB_LABEL_NODE="rknand0p2", FAKE_ADB_LABEL="s" * 65)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual([x["name"] for x in self.manifest()["regions"]], ["head", "boot", "rknand0p2"])

    def test_hostile_userdata_label_still_fails_closed(self):
        # A userdata label that isn't plain falls back to the node, so no userdata entry is found.
        r = self.run_tool(FAKE_ADB_LABEL_NODE="rknand0p3", FAKE_ADB_LABEL="userdata\x1b[0m")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("no userdata entry", r.stdout + r.stderr)
        self.assertNotIn("\x1b", r.stdout + r.stderr)
        with open(self.log) as f:
            self.assertNotIn("dd if=", f.read())

    def test_safe_label_rule(self):
        safe_label = load_tool().safe_label
        self.assertEqual(safe_label("boot", "rknand0p1"), "boot")
        self.assertEqual(safe_label("vendor_a-1.0", "rknand0p4"), "vendor_a-1.0")
        self.assertEqual(safe_label("a" * 64, "rknand0p1"), "a" * 64)
        self.assertEqual(safe_label("a" * 65, "rknand0p1"), "rknand0p1")
        self.assertEqual(safe_label("", "rknand0p1"), "rknand0p1")
        self.assertEqual(safe_label(None, "rknand0p1"), "rknand0p1")
        self.assertEqual(safe_label("boot\n", "rknand0p1"), "rknand0p1")  # no trailing newline
        self.assertEqual(safe_label("\x1b[31mboot", "rknand0p1"), "rknand0p1")
        self.assertEqual(safe_label("bo/ot", "rknand0p1"), "rknand0p1")
        self.assertEqual(safe_label("b\u00f6ot", "rknand0p1"), "rknand0p1")  # ASCII only
        self.assertEqual(safe_label("\uff42oot", "rknand0p1"), "rknand0p1")  # fullwidth b

    def test_worktree_refusal_suggests_a_generic_place(self):
        out = os.path.join(self.tmp, ".claude", "worktrees", "wt", "backups", "ssa-test")
        r = self.run_tool(out=out)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertIn("~/homeboard-backups/ssa-<YYYYMMDD>", r.stderr)
        self.assertNotIn("Projects", r.stderr)

    def test_progress_lines_name_regions_and_chunks(self):
        r = self.run_tool()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("  system: hashing on device...", r.stdout)
        self.assertRegex(r.stdout, r"  system: \d+/\d+ MiB")


if __name__ == "__main__":
    unittest.main()
