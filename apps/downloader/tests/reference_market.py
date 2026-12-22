"""An original supply/demand storyboard for visual regression and editor/export parity."""
from copy import deepcopy

BRIEF = "video penjelasan prinsip ekonomi demand supply"
OUTPUT = {"width": 1080, "height": 1920, "fps": 30, "duration": 15}
STYLE = "doorless-infographics-flat-motion"
REQUEST = {"mode": "scene", "prompt": BRIEF, "guided": True, "actionDirection": True, "slots": [],
           "briefPlanner": 1, "referenceArt": 1, "profile": {"id": STYLE, "version": 1}}


def piece(d, color, **kwargs):
    return {"d": d, "color": color, **kwargs}


def artwork(key, name, bounds, pieces, subject=None, **fields):
    x, y, width, height = bounds
    return {"id": key, "name": name, "kind": "shape", "x": x, "y": y, "width": width, "height": height,
            "painting": pieces, **({"subjectId": subject} if subject else {}), **fields}


def actor(key, name, subject, crop, gesture, facing, box):
    x, y, width, height = box
    return {"id": key, "kind": "shape", "name": name, "subjectId": subject, "x": x, "y": y, "width": width, "height": height,
            "figure": {"actor": key, "gesture": gesture, "facing": facing, "crop": crop}}


def rect(x, y, w, h):
    return f"M{x} {y}h{w}v{h}h{-w}Z"


def market_set(warm=False):
    wall, trim, shadow = ("#D9A947", "#ECC47E", "#B67C3A") if warm else ("#77CFC3", "#BCE9D1", "#489D96")
    pieces = [piece(rect(0, 0, 100, 100), wall),
              piece("M0 36L100 17V39L0 55Z", trim),
              piece("M0 72H100V100H0Z", "#D5A26C"), piece("M0 75H100V77H0Z", "#B8845B")]
    for x in [4, 35, 69, 94]:
        pieces.extend([piece(rect(x, 14, 2, 57), shadow), piece(rect(x+2, 14, .8, 57), trim)])
    pieces.extend([piece("M0 0H100V13L96 16H4L0 13Z", "#2C5059"),
                   piece("M0 2H100V4H0Z", "#507980"), piece("M0 6H100V7H0Z", "#172E3F"),
                   piece("M0 9H100L100 20H0Z", "#FFE7BA")])
    for x in range(0, 100, 20):
        pieces.append(piece(f"M{x} 9h10l-1 10q-4 4 -10 0Z", "#C84B45"))
    return artwork("arcade", "Pasar jeruk", (0, 0, 1, 1), pieces)


def counter():
    return artwork("counter", "Meja pasar", (0, .62, 1, .38), [
        piece("M0 4L100 0V100H0Z", "#A36E59"), piece("M0 4L100 0V6L0 11Z", "#F0C59B"),
        piece("M0 12L100 7V10L0 16Z", "#7D5145"),
        piece("M4 19L42 17V69H4ZM47 17L95 14V69H47Z", "#CF9A77"),
        piece("M6 21L40 19V22L7 24V65H6ZM50 19L93 16V19L51 22V65H50Z", "#DFB490"),
    ])


def crate(key, x, y, size, subject, dx=0):
    art = [piece("M3 41L89 34L98 43L12 52Z", "#754733")]
    for row in (1, 0):
        for i in range(4-row):
            cx=17+i*18+row*8
            cy=37-row*14
            art.extend([piece(f"M{cx} {cy-10}c15 -3 18 20 2 23c-17 3 -20 -18 -2 -23Z", "#D87532" if row else "#ED9031"),
                        piece(f"M{cx-5} {cy-5}q2 -4 6 -4", "#FFC268", stroke=2),
                        piece(f"M{cx-3} {cy-8}q2 -9 10 -8q-2 8 -10 8Z", "#467859")])
    art += [piece("M3 44L90 39V85L6 95Z", "#C8884D"), piece("M90 39L99 43V80L90 85Z", "#80533B"),
            piece("M6 54L88 48V53L6 60ZM6 72L88 65V69L6 77Z", "#A4623C"),
            piece("M8 47L15 46V89L8 90ZM79 41L86 40V81L79 83Z", "#E0A86D")]
    fields = {"keyframes": [[0,0,0,1,0,1,1],[70,dx,0,1,0,1,1],[100,dx,0,1,0,1,1]]} if dx else {}
    return artwork(key, "Peti jeruk", (x,y,size,size*.65), art, subject, **fields)


def dial():
    return artwork("price", "Penunjuk harga", (.32,.17,.36,.21), [
        piece("M50 2A48 48 0 1 1 49.9 2Z", "#263040"), piece("M50 6A44 44 0 1 1 49.9 6Z", "#FFF7DA"),
        piece("M13 56A38 38 0 0 1 46 14", "#51B6A6", stroke=5),
        piece("M49 14A37 37 0 0 1 87 54", "#DA6D52", stroke=5),
        piece("M12 58L19 57M17 36L23 39M32 19L35 25M50 14V21M68 19L65 25M82 35L76 38M87 55L81 55", "#534957", stroke=1.2),
        piece("M47 55L77 32L52 59Z", "#C93D46", pivot=[50,56], swing=-69, window=[8,70]),
        piece("M50 51A5 5 0 1 1 49.9 51Z", "#292844"),
        piece("M40 73H60", "#5D6F70", stroke=2),
    ], "demand")


def sample_records():
    buyer = actor("broker", "Pembeli jeruk", "demand", "bust", "receive", "right", (0,.31,.54,.35))
    seller = actor("chair", "Penjual jeruk", "supply", "bust", "offer", "left", (.4,.29,.60,.39))
    market = {"id": "pasar", "name": "Harga turun", "subjects": ["demand","supply"], "weight": 3, "shot": "wide",
              "before": "Satu peti menunggu di meja.", "action": "Demand bertambah saat harga turun dan pembeli mengambil jeruk.",
              "payoff": "Peti jeruk berpindah ke pembeli.", "camera": "locked", "palette": {"background": "#A36E59", "foreground": "#FFF7DE"},
              "elements": [market_set(), dial(), buyer, seller, counter(), crate("panen", .51,.56,.32,"demand",-.30)]}
    supplier = actor("trader", "Pemasok jeruk", "supply", "full", "point", "left", (.39,.22,.61,.53))
    supply = {"id":"pasokan", "name":"Pasokan pasar", "subjects":["supply"], "weight":2, "shot":"medium",
              "before":"Hanya satu peti di kios.", "action":"Penjual menambah supply jeruk saat harga naik.",
              "payoff":"Tiga peti jeruk tersedia.", "camera":"locked", "palette":{"background":"#A36E59","foreground":"#FFF7DE"},
              "elements":[market_set(True), supplier, counter(), crate("stock",.04,.53,.33,"supply"),
                          crate("stockdua",.5,.60,.35,"supply",-.19),crate("stocktiga",.64,.52,.29,"supply",-.10)]}
    close = {"id":"sepakat","name":"Harga seimbang","subjects":["demand","supply"],"weight":3,"shot":"detail",
             "before":"Pembeli dan pedagang menunggu.", "action":"Demand bertemu supply ketika pembeli menerima jeruk.",
             "payoff":"Jumlah yang diminta dan ditawarkan sama.", "camera":"locked", "palette":{"background":"#A36E59","foreground":"#FFF7DE"},
             "elements":[market_set(), actor("clerk","Pembeli di pasar","demand","bust","offer","right",(0,.255,.61,.49)),
                         actor("chair","Penjual di pasar","supply","bust","receive","left",(.42,.257,.58,.49)),
                         counter(),crate("akhir",.48,.53,.35,"demand",-.22)]}
    return [{"type":"intent","mode":"visual","action":None,"subjects":[{"id":"demand","evidence":"demand"},{"id":"supply","evidence":"supply"}]},
            {"type":"storyboard","scenes":deepcopy([market,supply,close])},
            {"type":"scene","id":"pasar","headline":"Harga turun, permintaan naik."},
            {"type":"scene","id":"pasokan","headline":"Harga naik, penjual menawarkan lebih banyak jeruk."},
            {"type":"scene","id":"sepakat","headline":"Harga seimbang saat jumlah yang diminta sama dengan yang ditawarkan."},
            {"type":"done"}]
