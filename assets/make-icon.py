# Draws the 32x32 pixel-art icon (a graphing calculator with a handheld-game screen). Needs Pillow.
from PIL import Image, ImageDraw
im = Image.new('RGBA', (32, 32), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
K, BODY, HI, LO = (20, 24, 22, 255), (52, 66, 62, 255), (86, 108, 100, 255), (34, 44, 42, 255)
G0, G1, G2, G3 = (15, 56, 15, 255), (48, 98, 48, 255), (139, 172, 15, 255), (155, 188, 15, 255)
# body
d.rectangle([6, 1, 25, 30], fill=K); d.point([(6, 1), (25, 1), (6, 30), (25, 30)], fill=(0, 0, 0, 0))
d.rectangle([7, 2, 24, 29], fill=BODY); d.line([(7, 2), (7, 29)], fill=HI); d.line([(7, 2), (24, 2)], fill=HI); d.line([(24, 3), (24, 29)], fill=LO); d.line([(8, 29), (24, 29)], fill=LO)
# screen with a little game scene
d.rectangle([8, 4, 23, 16], fill=K); d.rectangle([9, 5, 22, 15], fill=G3)
d.rectangle([9, 13, 22, 15], fill=G1); d.line([(9, 13), (22, 13)], fill=G0)
for x in range(10, 23, 4): d.point((x, 14), fill=G2)
for x, y in [(12, 8), (13, 8), (14, 8), (11, 9), (12, 9), (14, 9), (15, 9), (11, 10), (12, 10), (13, 10), (14, 10), (15, 10), (12, 11), (14, 11), (11, 12), (15, 12)]: d.point((x, y), fill=G0)
d.point((13, 9), fill=G3)
for x, y in [(19, 7), (18, 8), (19, 8), (20, 8), (19, 9)]: d.point((x, y), fill=G1)
# d-pad and two round buttons
d.rectangle([10, 19, 11, 24], fill=K); d.rectangle([8, 21, 13, 22], fill=K)
for bx, by in [(20, 19), (17, 22)]:
    d.rectangle([bx, by, bx + 2, by + 2], fill=(196, 48, 96, 255)); d.point((bx, by), fill=(236, 110, 150, 255))
# key rows
for y in (26,):
    for x in range(9, 23, 4): d.rectangle([x, y, x + 2, y + 1], fill=(200, 208, 200, 255))
im.save('assets/icon-32.png')
im.resize((512, 512), Image.NEAREST).save('assets/icon.png')

# Favicon: drawn separately at 16x16, since shrinking the 32x32 art blurs it in a browser tab.
PAL = {'.': (0, 0, 0, 0), 'K': K, 'B': BODY, 'H': HI, 'g': G3, 'd': G0, 'm': G1, 'r': (214, 58, 108, 255), 'w': (220, 228, 220, 255)}
ART = ['...KKKKKKKKKK...',
       '..KHHHHHHHHHHK..',
       '..KHKKKKKKKKBK..',
       '..KHKggggggKBK..',
       '..KHKgddggmKBK..',
       '..KHKddddgggKK..'.replace('gggKK', 'ggKBK'),
       '..KHKgdggdgKBK..',
       '..KHKmmmmmmKBK..',
       '..KHKKKKKKKKBK..',
       '..KHBBBBBBBBBK..',
       '..KHBKBBBBrrBK..',
       '..KHKKKBBBrrBK..',
       '..KHBKBrrBBBBK..',
       '..KHBBBrrBBBBK..',
       '..KHwwBwwBwwBK..',
       '...KKKKKKKKKK...']
fav = Image.new('RGBA', (16, 16))
for y, row in enumerate(ART):
    assert len(row) == 16, (y, row)
    for x, ch in enumerate(row): fav.putpixel((x, y), PAL[ch])
fav.save('assets/favicon-16.png')
fav.resize((32, 32), Image.NEAREST).save('favicon.ico', sizes=[(16, 16), (32, 32)])
fav.resize((256, 256), Image.NEAREST).save('assets/favicon-preview.png')
