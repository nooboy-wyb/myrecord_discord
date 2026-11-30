import io
import sys
import warnings
from pathlib import Path


def convert_webp(file):
    from PIL import Image, ImageOps, UnidentifiedImageError

    Image.MAX_IMAGE_PIXELS = 25_000_000
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(file, formats=["WEBP"]) as image:
                if getattr(image, "n_frames", 1) != 1:
                    raise ValueError("WEBP_ANIMATED")
                if image.width * image.height > 25_000_000:
                    raise ValueError("IMAGE_TOO_LARGE")
                image.load()
                converted = ImageOps.exif_transpose(image).convert("RGBA" if "A" in image.getbands() else "RGB")
                output = io.BytesIO()
                converted.save(output, format="PNG")
                if output.tell() > 5_000_000:
                    raise ValueError("IMAGE_TOO_LARGE")
                return output.getvalue()
    except (Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise ValueError("IMAGE_TOO_LARGE") from None
    except (UnidentifiedImageError, OSError):
        raise ValueError("WEBP_INVALID") from None


def main():
    try:
        result = convert_webp(Path(sys.argv[1]))
    except ImportError:
        print("IMAGE_CONVERTER_UNAVAILABLE", file=sys.stderr)
        return 3
    except ValueError as failure:
        code = str(failure) if str(failure) in {"WEBP_ANIMATED", "IMAGE_TOO_LARGE"} else "WEBP_INVALID"
        print(code, file=sys.stderr)
        return 2
    except Exception:
        print("IMAGE_CONVERSION_FAILED", file=sys.stderr)
        return 3
    sys.stdout.buffer.write(result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
