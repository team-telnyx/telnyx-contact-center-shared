"""Regression tests for edge cleanup; no product images are synthesized here."""

import importlib.util
from pathlib import Path
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location(
    "cleanup", Path(__file__).parents[1] / "scripts/clean-artwork-alpha.py")
cleanup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cleanup)


class AlphaCleanupTests(unittest.TestCase):
    def fixture(self):
        rgba = np.full((128, 128, 4), [255, 255, 255, 0], dtype=np.uint8)
        rgba[20:108, 20:108] = [90, 95, 100, 255]
        return rgba

    def test_clears_hidden_matte_and_near_transparent_speckles(self):
        rgba = self.fixture()
        rgba[2:6, 2:6, 3] = 2
        result, stats = cleanup.clean_alpha(rgba)
        self.assertTrue(np.all(result[result[:, :, 3] == 0] == 0))
        self.assertEqual(stats["lowAlphaPixelsCleared"], 16)
        np.testing.assert_array_equal(result[24:104, 24:104], rgba[24:104, 24:104])

    def test_removes_connected_white_matte_but_preserves_white_interior(self):
        rgba = self.fixture()
        rgba[30:40, 19] = [255, 255, 255, 255]
        rgba[50:60, 50:60] = [255, 255, 255, 255]
        result, _ = cleanup.clean_alpha(rgba)
        self.assertTrue(np.all(result[30:40, 19, 3] == 0))
        np.testing.assert_array_equal(result[50:60, 50:60], rgba[50:60, 50:60])

    def test_preserves_narrow_cable_and_separate_product_piece(self):
        rgba = self.fixture()
        rgba[100:121, 40:42] = [40, 40, 40, 255]
        rgba[5:15, 5:15] = [120, 120, 120, 255]
        result, _ = cleanup.clean_alpha(rgba)
        self.assertTrue(np.all(result[108:121, 40:42, 3] > 8))
        self.assertTrue(np.all(result[5:15, 5:15, 3] > 8))
        self.assertTrue(np.all(result[:, :, 3] <= rgba[:, :, 3]))

    def test_preserves_bright_metal_band_connected_to_transparency(self):
        rgba = self.fixture()
        rgba[40:48, 20:36, :3] = 255
        result, _ = cleanup.clean_alpha(rgba)
        np.testing.assert_array_equal(result[40:48, 22:36], rgba[40:48, 22:36])

    def test_rejects_empty_product_extraction(self):
        rgba = np.zeros((128, 128, 4), dtype=np.uint8)
        with self.assertRaisesRegex(ValueError, "manual masking"):
            cleanup.clean_alpha(rgba)


if __name__ == "__main__":
    unittest.main()
