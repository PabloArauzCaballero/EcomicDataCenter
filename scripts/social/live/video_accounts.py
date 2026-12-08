"""Cómo se clasifica una cuenta de video y las marcas de venta (`analyze_videos.py`)."""

from __future__ import annotations

import re
from collections import Counter
from live_lexicon import FOREIGN, PRODUCT_RUBRO, departments_in, fold, prices_in, products_in
from live_products import GENERIC_PRODUCTS


TACTICS: dict[str, re.Pattern[str]] = {
    "PRECIO": re.compile(r"\b(precio|bs\.?\s?\d|\d+\s?bs\b|bolivianos|a solo|desde \d|oferta de \d)"),
    "ENVIO": re.compile(r"\b(envio|envios|delivery|enviamos|a todo bolivia|a domicilio|encomienda|entrega)"),
    "CONTACTO": re.compile(r"(whatsapp|wsp|wasap|\binbox\b|\bdm\b|escribenos|escribeme|contacto|al privado|\+?591|\b[67]\d{7}\b|link en (la )?bio)"),
    "PROMO": re.compile(r"\b(oferta|promo|promocion|descuento|liquidacion|remate|2x1|rebaja|outlet|black friday|cyber)"),
    "LIVE": re.compile(r"(\blive\b|\ben ?vivo\b|#live|transmision|hoy a las \d)"),
    "SORTEO": re.compile(r"\b(sorteo|rifa|giveaway|ganador|premio)"),
    "MAYOR": re.compile(r"\b(por mayor|al por mayor|mayorista|docena|por cantidad)"),
    "NUEVO_STOCK": re.compile(r"\b(llego|llegaron|nuevo stock|novedades|nueva coleccion|recien llegado|reposicion|stock)"),
    "UNBOXING": re.compile(r"\b(abriendo|unboxing|desempacando|abrimos)"),
    "PEDIDOS": re.compile(r"\b(empacando|pedidos|pedido|preparando pedidos)"),
}
BOLIVIA = re.compile(r"(bolivia|🇧🇴|\bbs\b|bolivianos|\+?591|\bscz\b|\blpz\b|\bcbba\b)")


def classify_account(profile: dict, captions: list[str]) -> dict:
    bio = fold(f"{profile.get('nickname') or ''} {profile.get('bio') or ''}")
    text = " ".join([bio, *captions])
    products: Counter[str] = Counter()
    for product in products_in(bio):
        products[product] += 3
    for caption in captions:
        for product in products_in(caption):
            products[product] += 1
    by_rubro: Counter[str] = Counter()
    for product, weight in products.items():
        if product not in GENERIC_PRODUCTS or len(products) == 1:
            by_rubro[PRODUCT_RUBRO[product]] += weight
    rubro = by_rubro.most_common(1)[0][0] if by_rubro else None
    priced = sum(1 for caption in captions if prices_in(caption))
    selling = priced + sum(1 for caption in captions if TACTICS["ENVIO"].search(caption) or TACTICS["CONTACTO"].search(caption))
    if rubro == "GASTRONOMIA":
        kind = "GASTRONOMIA"
    elif rubro == "ENTRETENIMIENTO" or (rubro is None and re.search(r"(musica|cantante|gamer|gaming|free ?fire|dj\b|show|batalla)", text)):
        kind = "ENTRETENIMIENTO"
    elif rubro and selling:
        kind = "VENTA"
    else:
        kind = None
    places = departments_in(bio) or departments_in(text)
    bolivian = bool(places) or bool(BOLIVIA.search(text))
    foreign = bool(FOREIGN.search(bio)) and not bolivian
    return {
        "kind": kind,
        "rubro": rubro or ("ENTRETENIMIENTO" if kind == "ENTRETENIMIENTO" else None),
        "city": Counter(places).most_common(1)[0][0] if places else None,
        "bolivian": bolivian and not foreign,
    }
