import hashlib
import io
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts" / "qq" / "core"))
from convert_webp import convert_webp


class WebpConversionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.file = Path(self.temporary.name) / "original.webp"

    def tearDown(self):
        self.temporary.cleanup()

    def test_pixels_transparency_and_original_are_preserved(self):
        for mode, color in [("RGB", (12, 99, 211)), ("RGBA", (12, 99, 211, 100))]:
            Image.new(mode, (24, 16), color).save(self.file, format="WEBP", lossless=True)
            original_hash = hashlib.sha256(self.file.read_bytes()).hexdigest()
            converted = convert_webp(self.file)
            with Image.open(io.BytesIO(converted)) as output, Image.open(self.file) as source:
                self.assertEqual(output.format, "PNG")
                self.assertEqual(output.size, source.size)
                self.assertEqual(output.convert("RGBA").tobytes(), source.convert("RGBA").tobytes())
            self.assertEqual(hashlib.sha256(self.file.read_bytes()).hexdigest(), original_hash)

    def test_animated_webp_is_rejected_without_losing_later_frames(self):
        frames = [Image.new("RGB", (8, 8), color) for color in ["red", "blue"]]
        frames[0].save(self.file, format="WEBP", save_all=True, append_images=frames[1:], duration=100)
        with self.assertRaisesRegex(ValueError, "WEBP_ANIMATED"):
            convert_webp(self.file)

    def test_invalid_or_mislabeled_file_is_rejected(self):
        self.file.write_bytes(b"RIFF0000WEBPbroken")
        with self.assertRaisesRegex(ValueError, "WEBP_INVALID"):
            convert_webp(self.file)
        Image.new("RGB", (8, 8), "red").save(self.file, format="PNG")
        with self.assertRaisesRegex(ValueError, "WEBP_INVALID"):
            convert_webp(self.file)


if __name__ == "__main__":
    unittest.main()
