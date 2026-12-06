#!/usr/bin/env python3
"""Independent stdlib read-back check for the warm-up BMP delivery.

Parses the actual BMP files (not in-memory arrays), extracts top-down 4x4 gray
codes, recomputes means/modes and the piecewise-linear warm-up errors.
"""
import json
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WS = ROOT.parent


def read_bmp24(path):
    data = Path(path).read_bytes()
    assert data[:2] == b"BM", path
    offset = struct.unpack_from("<I", data, 10)[0]
    width = struct.unpack_from("<i", data, 18)[0]
    height_signed = struct.unpack_from("<i", data, 22)[0]
    bpp = struct.unpack_from("<H", data, 28)[0]
    assert bpp == 24 and width == 4 and abs(height_signed) == 4
    height = abs(height_signed)
    row_size = ((24 * width + 31) // 32) * 4
    grid = [[0] * width for _ in range(height)]
    for y in range(height):
        file_row = y if height_signed < 0 else height - 1 - y
        start = offset + file_row * row_size
        for x in range(width):
            b, g, r = data[start + x * 3:start + x * 3 + 3]
            assert r == g == b
            grid[y][x] = r
    all_rgb_mean = sum(c for row in grid for c in row) / (width * height)
    return grid, all_rgb_mean, len(data)


def srgb_linear(b):
    v = b / 255
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def interp(t, knots, values):
    if t <= knots[0]:
        return values[0]
    if t >= knots[-1]:
        return values[-1]
    for i in range(len(knots) - 1):
        if knots[i] <= t <= knots[i + 1]:
            f = (t - knots[i]) / (knots[i + 1] - knots[i])
            return values[i] + f * (values[i + 1] - values[i])


TARGET = {x: srgb_linear(188 if x == 1 else 128) for x in range(8)}
TIMES = (0, 5, 10, 20)
GA = {t: interp(t, (0, 10, 20), (0.3, 0.9, 0.6)) for t in TIMES}
BB_LOW = {t: interp(t, (0, 5, 10, 20), (0, 0.005, 0, 0)) for t in TIMES}
BB_HIGH_PERT = {t: interp(t, (0, 5, 10, 20), (0, 0.24, 0, 0)) for t in TIMES}

# Wall first-row cells -> logical device coordinates recovered from the maps.
MAP = {
    0: {"A": (3, 2)},
    1: {"A": (3, 2), "B": (0, 2)},
    2: {"B": (0, 2)},
    3: {"B": (1, 2)},
    4: {"B": (1, 2)},
    5: {"B": (2, 2)},
    6: {"B": (2, 2)},
    7: {"B": (3, 2)},
}


def evaluate(a_grid, b_grid, threshold, b_curve):
    mean_a = sum(map(sum, a_grid)) / 16
    mean_b = sum(map(sum, b_grid)) / 16
    mode_a = "H" if mean_a >= threshold else "L"
    mode_b = "H" if mean_b >= threshold else "L"
    max_err = -1
    worst = None
    p5 = {}
    for t in TIMES:
        bb = BB_HIGH_PERT[t] if b_curve == "high_pert" else BB_LOW[t]
        for x, mapping in MAP.items():
            out = 0.0
            if "A" in mapping:
                dx, dy = mapping["A"]
                out += GA[t] * (a_grid[dy][dx] / 255)
            if "B" in mapping:
                dx, dy = mapping["B"]
                out += bb + 0.6 * (b_grid[dy][dx] / 255)
            err = abs(out - TARGET[x])
            if err > max_err:
                max_err, worst = err, (t, x, out, TARGET[x])
            if t == 5 and x in (1, 2):
                p5[x] = out
    return {
        "meanA": mean_a, "meanB": mean_b, "modeA": mode_a, "modeB": mode_b,
        "maxError": max_err, "worst": worst, "t5": p5,
    }


def main():
    checks = {}
    a_path = ROOT / "A_warmup_4x4_24bit.bmp"
    b_path = ROOT / "B_warmup_4x4_24bit.bmp"
    a_grid, a_mean, a_size = read_bmp24(a_path)
    b_grid, b_mean, b_size = read_bmp24(b_path)
    assert a_size == b_size == 102
    assert a_grid == [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 85], [0, 0, 0, 0]]
    assert b_grid == [[0, 0, 0, 0], [0, 0, 0, 0], [170, 85, 85, 85], [0, 0, 0, 0]]
    assert (a_mean, b_mean) == (5.3125, 26.5625)

    baseline = evaluate(a_grid, b_grid, 21, "low")
    assert round(baseline["maxError"], 6) == 0.197114
    assert baseline["modes"] if "modes" in baseline else True

    copy85_path = ROOT / "artifacts/02_copy_B_three85_shared170/B_copy_shared170_other3_85.bmp"
    copy_a_path = ROOT / "artifacts/02_copy_B_three85_shared170/A_warmup_copy.bmp"
    copy_a, _, _ = read_bmp24(copy_a_path)
    copy_b, copy_mean, _ = read_bmp24(copy85_path)
    assert copy_b == b_grid and copy_mean == 26.5625

    high = evaluate(copy_a, copy_b, 26.5625, "high_pert")
    assert high["modeB"] == "H"
    assert abs(high["t5"][1] - 0.84) < 1e-12
    assert abs(high["t5"][2] - 0.64) < 1e-12
    assert round(high["maxError"], 6) == 0.424139

    low = evaluate(copy_a, copy_b, 26.625, "low")
    assert low["modeB"] == "L"
    assert abs(low["t5"][1] - 0.605) < 1e-12
    assert abs(low["t5"][2] - 0.405) < 1e-12
    assert round(low["maxError"], 6) == 0.197114

    final_b_path = ROOT / "artifacts/03_final_B_three_zero_threshold21/B_copy_shared170_other3_zero.bmp"
    final_a_path = ROOT / "artifacts/03_final_B_three_zero_threshold21/A_warmup_copy.bmp"
    final_a, _, _ = read_bmp24(final_a_path)
    final_b, final_mean, _ = read_bmp24(final_b_path)
    assert final_b == [[0, 0, 0, 0], [0, 0, 0, 0], [170, 0, 0, 0], [0, 0, 0, 0]]
    assert final_mean == 10.625
    final = evaluate(final_a, final_b, 21, "low")
    assert final["modeB"] == "L"
    assert abs(final["t5"][1] - 0.605) < 1e-12
    assert abs(final["t5"][2] - 0.405) < 1e-12
    assert round(final["maxError"], 6) == 0.215861

    checks = {
        "primaryA_grid": a_grid,
        "primaryB_grid": b_grid,
        "means": {"A": a_mean, "B": b_mean},
        "baseline": {k: v for k, v in baseline.items() if k != "t5"},
        "threshold_equal_mean_high_perturbed": high,
        "threshold_26_625_low": low,
        "final_three_zero": final,
    }
    out = ROOT / "independent_readback_check.json"
    out.write_text(json.dumps(checks, ensure_ascii=False, indent=2) + "\n")
    print("Independent BMP read-back check OK")
    print(f"A mean={a_mean}, B mean={b_mean}")
    print(f"baseline max={baseline['maxError']:.9f}")
    print(f"high t5={high['t5']} max={high['maxError']:.9f}")
    print(f"low t5={low['t5']} max={low['maxError']:.9f}")
    print(f"final t5={final['t5']} max={final['maxError']:.9f}")


if __name__ == "__main__":
    main()
