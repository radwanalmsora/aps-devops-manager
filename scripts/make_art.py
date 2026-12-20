"""Generates media/icon.png, media/banner.png and media/architecture.png (original artwork)."""
import math
from PIL import Image, ImageDraw, ImageFont, ImageFilter

FONT = "/usr/share/fonts/opentype/inter/Inter-{}.otf"
NAVY, BLUE, CYAN, AMBER = (11, 29, 58), (22, 84, 201), (94, 227, 255), (255, 176, 32)

def lerp(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

def gradient(w, h, c1, c2):
    g = Image.new("RGB", (w, h))
    px = g.load()
    for y in range(h):
        for x in range(w):
            px[x, y] = lerp(c1, c2, (x / w * 0.5 + y / h * 0.5))
    return g

def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size - 1, size - 1), radius, fill=255)
    return m

def cube_points(cx, cy, r):
    k = r * math.cos(math.radians(30))
    top, ur, lr = (cx, cy - r), (cx + k, cy - r / 2), (cx + k, cy + r / 2)
    bot, ll, ul = (cx, cy + r), (cx - k, cy + r / 2), (cx - k, cy - r / 2)
    return top, ur, lr, bot, ll, ul, (cx, cy)

def draw_icon(S=1024):
    bg = gradient(S, S, (9, 24, 52), (20, 66, 140)).convert("RGBA")
    cx, cy, R = S // 2, int(S * 0.52), int(S * 0.29)
    ang = 20
    a, b = int(S * 0.43), int(S * 0.15)
    ring = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(ring).ellipse((cx - a, cy - b, cx + a, cy + b), outline=(94, 227, 255, 235), width=int(S * 0.022))
    front = ring.copy()
    ImageDraw.Draw(front).rectangle((0, 0, S, cy), fill=(0, 0, 0, 0))
    ring_r = ring.rotate(ang, center=(cx, cy), resample=Image.BICUBIC)
    front_r = front.rotate(ang, center=(cx, cy), resample=Image.BICUBIC)
    glow = ring_r.filter(ImageFilter.GaussianBlur(S * 0.012))
    bg.alpha_composite(glow)
    bg.alpha_composite(ring_r)

    top, ur, lr, bot, ll, ul, c = cube_points(cx, cy, R)
    cube = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(cube)
    d.polygon([top, ur, c, ul], fill=(150, 238, 255, 255))
    d.polygon([ul, c, bot, ll], fill=(45, 140, 255, 255))
    d.polygon([ur, lr, bot, c], fill=(22, 84, 201, 255))
    edge = (9, 24, 52, 255)
    w = int(S * 0.012)
    for poly in ([top, ur, lr, bot, ll, ul, top], [ul, c, ur], [c, bot]):
        d.line(poly, fill=edge, width=w, joint="curve")
    bg.alpha_composite(cube)
    bg.alpha_composite(front_r)

    # nodes on the ring
    th = math.radians(ang)
    def on_ring(t):
        dx, dy = a * math.cos(math.radians(t)), b * math.sin(math.radians(t))
        return cx + dx * math.cos(th) + dy * math.sin(th), cy - dx * math.sin(th) + dy * math.cos(th)
    nd = ImageDraw.Draw(bg)
    for t, col, rad in ((200, (232, 245, 255), 0.034), (335, (94, 227, 255), 0.03), (95, AMBER, 0.048)):
        x, y = on_ring(t)
        r = S * rad
        nd.ellipse((x - r * 1.5, y - r * 1.5, x + r * 1.5, y + r * 1.5), fill=(9, 24, 52, 255))
        nd.ellipse((x - r, y - r, x + r, y + r), fill=col + (255,))
    # keyhole on the left face = secure keys
    kx, ky = cx - R * 0.43, cy + R * 0.16
    kr = R * 0.12
    nd.ellipse((kx - kr, ky - kr, kx + kr, ky + kr), fill=(9, 24, 52, 255))
    nd.polygon([(kx - kr * 0.5, ky + kr * 0.4), (kx + kr * 0.5, ky + kr * 0.4), (kx + kr * 0.8, ky + kr * 2.3), (kx - kr * 0.8, ky + kr * 2.3)], fill=(9, 24, 52, 255))
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(bg, (0, 0), rounded_mask(S, int(S * 0.2)))
    return out

icon = draw_icon()
icon.resize((256, 256), Image.LANCZOS).save("media/icon.png", optimize=True)

def font(w, s): return ImageFont.truetype(FONT.format(w), s)

def banner():
    W, H = 1280, 400
    img = gradient(W, H, (9, 24, 52), (20, 66, 140)).convert("RGBA")
    d = ImageDraw.Draw(img)
    for i in range(-10, 40):  # faint isometric grid
        x = 760 + i * 52
        d.line([(x, 0), (x + 230, H)], fill=(94, 227, 255, 9), width=1)
        d.line([(x + 230, 0), (x, H)], fill=(94, 227, 255, 9), width=1)
    img.alpha_composite(icon.resize((220, 220), Image.LANCZOS), (80, 90))
    d.text((340, 100), "APS (Forge)", font=font("Bold", 74), fill=(232, 245, 255))
    d.text((340, 184), "DevOps Manager", font=font("Bold", 74), fill=CYAN)
    d.text((344, 288), "Buckets, translations, automation and webhooks for APS", font=font("Regular", 27), fill=(185, 201, 232))
    d.text((344, 326), "Your own keys. Stored in your OS keychain. Direct to Autodesk.", font=font("Medium", 25), fill=AMBER)
    img.convert("RGB").save("media/banner.png", optimize=True)

def box(d, xy, title, lines, accent):
    x0, y0, x1, y1 = xy
    d.rounded_rectangle(xy, 18, fill=(16, 38, 75), outline=accent, width=3)
    d.text((x0 + 24, y0 + 18), title, font=font("Bold", 26), fill=(232, 245, 255))
    for i, ln in enumerate(lines):
        d.text((x0 + 24, y0 + 66 + i * 36), ln, font=font("Regular", 22), fill=(185, 201, 232))

def arrow(d, p, q, col=CYAN):
    d.line([p, q], fill=col, width=5)
    ang = math.atan2(q[1] - p[1], q[0] - p[0])
    for s in (-1, 1):
        d.line([q, (q[0] - 20 * math.cos(ang + s * 0.45), q[1] - 20 * math.sin(ang + s * 0.45))], fill=col, width=5)

def architecture():
    W, H = 1280, 540
    img = Image.new("RGB", (W, H), (9, 24, 52))
    d = ImageDraw.Draw(img)
    d.text((48, 30), "How your keys and tokens travel", font=font("Bold", 36), fill=(232, 245, 255))
    d.text((48, 82), "No server of ours sits in between. Everything runs on the developer's machine.", font=font("Regular", 22), fill=(185, 201, 232))
    box(d, (48, 150, 420, 330), "Your machine: VS Code", ["Extension host", "Access tokens: memory only", "Auto-refresh before expiry"], CYAN)
    box(d, (48, 352, 420, 516), "OS keychain", ["Windows Credential Manager", "macOS Keychain, libsecret"], AMBER)
    box(d, (800, 150, 1232, 516), "developer.api.autodesk.com", ["OAuth v2 (2-legged, 3-legged PKCE)", "OSS buckets and objects", "Model Derivative translations", "Design Automation work items", "Webhooks, Hubs and projects"], BLUE)
    arrow(d, (234, 352), (234, 332), AMBER)
    arrow(d, (420, 240), (800, 240))
    arrow(d, (800, 300), (420, 300), (45, 212, 167))
    d.text((470, 190), "HTTPS, your own keys", font=font("Medium", 21), fill=CYAN)
    d.text((470, 318), "tokens and results", font=font("Medium", 21), fill=(45, 212, 167))
    for i, t in enumerate(("No proxy server", "No shared rate limit", "Keys never touch our servers")):
        d.text((470, 400 + i * 34), t, font=font("Bold", 22), fill=AMBER)
    img.save("media/architecture.png", optimize=True)

banner()
architecture()
