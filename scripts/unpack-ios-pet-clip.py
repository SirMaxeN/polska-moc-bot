"""Extract grayscale pixels and original timestamps from a Botyslaw pet clip."""

import argparse
import json
import struct
from pathlib import Path


def unpack(clip: Path, output: Path) -> None:
    with clip.open("rb") as source:
        metadata = json.loads(source.readline(1024))
        width, height, frames = (metadata[key] for key in ("width", "height", "frames"))
        if metadata["version"] != 1 or not (1 <= width <= 360 and 1 <= height <= 640 and frames > 0):
            raise ValueError("Invalid pet clip metadata")
        pixels = width * height
        if clip.stat().st_size - source.tell() != frames * (8 + pixels):
            raise ValueError("The pet clip has an incomplete frame")
        with output.with_suffix(".gray").open("wb") as images, output.with_suffix(".csv").open(
            "w", encoding="ascii", newline=""
        ) as timestamps:
            timestamps.write("frame,timestamp_ms\n")
            for index in range(frames):
                timestamp = struct.unpack("<q", source.read(8))[0]
                images.write(source.read(pixels))
                timestamps.write(f"{index},{timestamp}\n")
    print(f"{width}x{height}, {frames} frames, row pitch {metadata['pitch']}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("clip", type=Path)
    parser.add_argument("output", type=Path, help="Output path stem for .gray and .csv")
    args = parser.parse_args()
    unpack(args.clip, args.output)
