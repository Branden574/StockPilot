"""Offline check for smoke.paste_choice(): no simulator needed.

Run: python3 -I -m unittest apps/mobile/scripts/smoke/test_paste_choice.py
(or `python3 test_paste_choice.py` from this folder).
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import smoke  # noqa: E402


def el(x, y, w, h, label="Paste"):
    return {"AXLabel": label, "frame": {"x": x, "y": y, "width": w, "height": h}}


class PasteChoice(unittest.TestCase):
    def test_skips_keyboard_shortcut_bar_icon_on_ipad(self):
        bar = el(700, 974, 22, 22)       # shortcut-bar icon button, low and narrow
        menu = el(400, 300, 70, 44)      # long-press edit menu entry, near the field
        self.assertIs(smoke.paste_choice([bar, menu]), menu)
        self.assertIs(smoke.paste_choice([menu, bar]), menu)

    def test_single_menu_entry_is_kept(self):
        menu = el(100, 200, 70, 44)
        self.assertIs(smoke.paste_choice([menu]), menu)

    def test_only_shortcut_bar_icon_means_no_choice(self):
        self.assertIsNone(smoke.paste_choice([el(700, 974, 22, 22)]))

    def test_no_hits_means_no_choice(self):
        self.assertIsNone(smoke.paste_choice([]))


if __name__ == "__main__":
    unittest.main()
