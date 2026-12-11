"""Draws media/icon.png (128x128): a meshed tube colored with the Turbo color map. Needs Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

S = 1024  # drawn large, then downscaled for anti-aliasing


def turbo(x):
    c = lambda v: max(0.0, min(1.0, v))
    r = 0.13572138 + x * (4.6153926 + x * (-42.66032258 + x * (132.13108234 + x * (-152.94239396 + x * 59.28637943))))
    g = 0.09140261 + x * (2.19418839 + x * (4.84296658 + x * (-14.18503333 + x * (4.27729857 + x * 2.82956604))))
    b = 0.1066733 + x * (12.64194608 + x * (-60.58204836 + x * (110.36276771 + x * (-89.90310912 + x * 27.34824973))))
    return tuple(int(255 * c(v)) for v in (r, g, b))


bg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(bg).rounded_rectangle([24, 24, S - 24, S - 24], radius=200, fill=(30, 36, 48, 255))

x0, x1, yc, h, ew = 250, 780, 512, 300, 150  # axis from x0 to x1, diameter h, end-ellipse width ew
a = ew / 2


def half_height(x):
    """Half height of the tube silhouette (the far end is the right half of an ellipse)."""
    return h / 2 if x <= x1 else (h / 2) * max(0.0, 1 - ((x - x1) / a) ** 2) ** 0.5


tube = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(tube)
for x in range(x0, int(x1 + a) + 1):
    t = 0.05 + 0.85 * min(1.0, (x - x0) / (x1 - x0))
    d.line([(x, yc - half_height(x)), (x, yc + half_height(x))], fill=turbo(t) + (255,))
# Darken towards the lower side of the tube.
shade = Image.new("L", (S, S), 0)
sd = ImageDraw.Draw(shade)
for y in range(int(yc - h / 2), int(yc + h / 2) + 1):
    k = (y - (yc - h / 2)) / h
    sd.line([(0, y), (S, y)], fill=int(120 * max(0.0, k - 0.4) / 0.6))
body = tube.getchannel("A")
tube = Image.composite(Image.new("RGBA", (S, S), (8, 10, 18, 255)), tube, shade)
tube.putalpha(body)
d = ImageDraw.Draw(tube)
# mesh: near halves of the rings and a few axial lines
for i in range(1, 8):
    x = x0 + (x1 - x0) * i / 7.6
    d.arc([x - a, yc - h / 2, x + a, yc + h / 2], start=90, end=270, fill=(18, 22, 32, 160), width=6)
for f in (-0.3, 0.02, 0.32):
    y = yc + f * h
    d.line([(x0, y), (x1 + a * (1 - (2 * f) ** 2) ** 0.5, y)], fill=(18, 22, 32, 120), width=5)
d.arc([x1 - a, yc - h / 2, x1 + a, yc + h / 2], start=270, end=90, fill=(255, 205, 160, 255), width=8)
# inlet face, nearest to the viewer
d.ellipse([x0 - a, yc - h / 2, x0 + a, yc + h / 2], fill=turbo(0.06) + (255,), outline=(160, 196, 255, 255), width=10)

tube = tube.rotate(24, resample=Image.BICUBIC, center=(S / 2, S / 2))
shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
shadow.putalpha(tube.getchannel("A").point(lambda a: int(a * 0.45)))
shadow = shadow.filter(ImageFilter.GaussianBlur(18)).transform((S, S), Image.AFFINE, (1, 0, -10, 0, 1, -22))
img = Image.alpha_composite(Image.alpha_composite(bg, shadow), tube)
out = Path(__file__).resolve().parents[1] / "media" / "icon.png"
img.resize((128, 128), Image.LANCZOS).save(out)

print("wrote", out)
