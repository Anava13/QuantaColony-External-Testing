"""The photo formats a project accepts, and how each is read (Qt-free).

Pillow reads JPEG, PNG, TIFF, BMP, GIF, WebP, AVIF, JPEG 2000, PSD and most other image formats; pillow-heif
adds HEIC and HEIF (iPhone photos). A project stores these files exactly as uploaded and reads them with
Pillow wherever the photo is shown or measured.

Camera RAW files (DNG, CR2, CR3, NEF, ARW, ...) hold sensor data that must be developed into an image
first. They are developed once, on import, with rawpy (LibRaw: camera white balance, 8-bit sRGB), and the
project stores the developed image as a PNG named after the RAW file.

    EXTENSIONS          the extensions the photo dialog lists
    dialog_filter()     the file dialog's filter: the photo formats, then all files
    open_photo(source)  a Pillow image of a photo (path or bytes), RAW files developed
    photo_size(path)    (width, height) without decoding the pixels; None when unreadable
    preview(path, size) an RGB Pillow image no larger than size × size
    to_rgb(image)       8-bit RGB pixels of any Pillow image (16-bit and float images scaled)
    stored_photo(...)   (content, file name) as the project keeps them
"""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np
from PIL import Image

try:                                              # HEIC / HEIF; absent in the browser study (Pyodide)
    from pillow_heif import register_heif_opener
    register_heif_opener()
    HEIF = True
except ImportError:
    HEIF = False

try:                                              # camera RAW
    import rawpy
except ImportError:
    rawpy = None

RAW_EXTENSIONS = (".dng", ".cr2", ".cr3", ".crw", ".nef", ".nrw", ".arw", ".srf", ".sr2", ".orf", ".rw2",
                  ".raf", ".pef", ".srw", ".raw", ".rwl", ".3fr", ".erf", ".kdc", ".dcr", ".mrw", ".x3f",
                  ".iiq", ".mos")
PILLOW_EXTENSIONS = (".jpg", ".jpeg", ".jpe", ".jfif", ".png", ".tif", ".tiff", ".bmp", ".dib", ".gif",
                     ".webp", ".avif", ".jp2", ".j2k", ".jpx", ".jpf", ".ppm", ".pgm", ".pbm", ".pnm",
                     ".tga", ".psd", ".qoi", ".pcx", ".sgi", ".ico", ".icns", ".dds", ".im")
HEIF_EXTENSIONS = (".heic", ".heif", ".hif", ".heics", ".heifs")
EXTENSIONS = PILLOW_EXTENSIONS + HEIF_EXTENSIONS + RAW_EXTENSIONS


def dialog_filter() -> str:
    """Photo formats first (both letter cases, for file systems that tell them apart), then all files:
    a file with another extension is still added when Pillow can read it."""
    patterns = " ".join(f"*{e} *{e.upper()}" for e in EXTENSIONS)
    return f"Photos ({patterns});;All files (*)"


def is_raw(name: str | Path) -> bool:
    return Path(str(name)).suffix.lower() in RAW_EXTENSIONS


def _develop(content: bytes) -> Image.Image:
    """A RAW file's sensor data as an 8-bit sRGB image (camera white balance, LibRaw's default demosaic)."""
    if rawpy is None:
        raise OSError("camera RAW files need the rawpy package")
    with rawpy.imread(io.BytesIO(content)) as raw:
        return Image.fromarray(raw.postprocess(use_camera_wb=_camera_wb(raw), output_bps=8))


def _camera_wb(raw) -> bool:
    """The camera's white balance when the file records a usable one; otherwise LibRaw's daylight balance."""
    return all(m > 0 for m in list(raw.camera_whitebalance)[:3])


def open_photo(source: str | Path | bytes, name: str = "") -> Image.Image:
    """A Pillow image of a photo. source: a path or the file's bytes (name then gives the extension)."""
    if isinstance(source, (str, Path)):
        name = name or str(source)
        content = Path(source).read_bytes() if is_raw(name) else None
        return _develop(content) if content is not None else Image.open(source)
    return _develop(bytes(source)) if is_raw(name) else Image.open(io.BytesIO(source))


def photo_size(path: str | Path) -> tuple[int, int] | None:
    """(width, height) of a photo, read from its header; None when no reader can open it."""
    try:
        if is_raw(path):
            if rawpy is None:
                return None
            with rawpy.imread(str(path)) as raw:
                sizes = raw.sizes
                flipped = sizes.flip in (5, 6)                    # turned a quarter
                return (sizes.height, sizes.width) if flipped else (sizes.width, sizes.height)
        with Image.open(path) as image:
            image.verify()
        with Image.open(path) as image:
            return image.size
    except Exception:
        return None


def preview(path: str | Path, size: int) -> Image.Image | None:
    """An RGB image no larger than size × size: a RAW file's embedded preview when it has one."""
    try:
        if is_raw(path) and rawpy is not None:
            with rawpy.imread(str(path)) as raw:
                try:
                    thumb = raw.extract_thumb()
                    image = (Image.open(io.BytesIO(thumb.data)) if thumb.format == rawpy.ThumbFormat.JPEG
                             else Image.fromarray(thumb.data))
                except (rawpy.LibRawNoThumbnailError, rawpy.LibRawUnsupportedThumbnailError):
                    image = Image.fromarray(raw.postprocess(use_camera_wb=_camera_wb(raw), half_size=True,
                                                            output_bps=8))
        else:
            image = Image.open(path)
            image.draft("RGB", (size, size))                       # JPEG: decode at a reduced scale
        small = Image.fromarray(to_rgb(image))
        small.thumbnail((size, size))
        return small
    except Exception:
        return None


def to_rgb(image: Image.Image) -> np.ndarray:
    """8-bit RGB pixels. 16-bit and 32-bit images (scanners, gel imagers) are scaled to their bit depth
    (a float image to its own maximum); Pillow's own conversion would clip them to white."""
    if image.mode in ("I;16", "I;16B", "I;16L", "I;16N"):
        array = np.asarray(image, dtype=np.float64) / 65535.0
    elif image.mode == "I":
        array = np.asarray(image, dtype=np.float64)
        array = array / (65535.0 if array.max() <= 65535 else float(array.max()))
    elif image.mode == "F":
        array = np.asarray(image, dtype=np.float64)
        top = float(np.nanmax(array)) if array.size else 1.0
        array = array / (top if top > 1 else 1.0)
    else:
        return np.array(image.convert("RGB"))
    gray = np.clip(np.nan_to_num(array) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return np.dstack([gray, gray, gray])


def stored_photo(content: bytes, file_name: str) -> tuple[bytes, str]:
    """What the project keeps: the file as uploaded, or for a RAW file its developed image as a PNG
    named after it (IMG_0012.CR2 becomes IMG_0012.png)."""
    if not is_raw(file_name):
        return content, file_name
    buffer = io.BytesIO()
    _develop(content).save(buffer, format="PNG")
    return buffer.getvalue(), f"{Path(file_name).stem}.png"
