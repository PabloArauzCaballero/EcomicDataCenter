#!/usr/bin/env python3
"""Construye las siembras de lugares del barrido del 2026-10-27, una por entrega.

    python scripts/places/build_oct27_places_seeds.py --deliveries <dir>/deliveries/2026-10-27 all

`<dir>` es el contenido de las ramas `datos/2026-10-27-*` (cada entrega trae su README y su
`manifest.json` con el sha256 de cada archivo; el constructor lo comprueba antes de leer).
Ver `docs/runbooks/places-load-2026-10-27.md`.

Seis carpetas, en este orden, y cada una se cruza con todo lo guardado y con las anteriores
de la lista —nunca con las posteriores, para que reconstruir una no cambie lo que dice otra—:

1. `bolivia-overture-2610-poi`: lo que Overture 2026-10-21.0 trae de nuevo frente a la
   2026-09-23.0 (`compare_prev.status = nuevo`), con confianza 0,3 o más, con las mismas
   reglas y el mismo voto del corpus que `build_overture_refresh_seed.py`.
2. `bolivia-osm-2610-poi`: los objetos del extracto de Geofabrik del 26-oct que el corpus no
   tenía por identificador, solo de las etiquetas que el corpus ya archivó con una familia
   clara (voto de los lugares de OpenStreetMap ya cargados).
3. `bolivia-official-2610-poi`: oficinas de entidades del Estado (SEGIP, Impuestos, Aduana,
   ABC, ENTEL, Correos…), mercados municipales de La Paz, aeropuertos de NAABOL, estaciones de
   servicio y de GNV de la ANH que faltaban y puntos de atención de la ASFI nuevos.
4. `bolivia-yango-poi`: restaurantes y tiendas del catálogo público de Yango Deli.
5. `bolivia-facebook-poi`: páginas públicas de comercios con ubicación declarada.
6. `bolivia-geoportal-poi`: capas de establecimientos de los geoportales de La Paz (GAMLP) y
   Santa Cruz (Guía Urbana del GAMSCS).

Segunda tanda (2026-10-30), al final del orden para no mover nada de las seis primeras:

7. `bolivia-facebook-nacional-poi`: lo que el lector nacional de páginas de Facebook leyó hasta
   el corte (entrega `deliveries/2026-10-30/facebook-nacional`, ver `facebook_nacional`).
8. `bolivia-gamlp-restaurant-poi`: el padrón de restaurantes del GAMLP (`sit:restaurantes`),
   solo los que se llaman con un nombre comercial (ver `gamlp_restaurants`).

Lo que NO se carga, y por qué, va en el runbook: directorios sin coordenadas (Páginas
Amarillas, boliviaempresas, CADECOCRUZ), PedidosYa (archivo de Wayback) y Uber Eats (2020),
y las capas de los geoportales con nombres de personas o sin nombre.

Privacidad (regla de todas las cargas): no viaja ningún teléfono ni correo —los de Overture y
Facebook son muchas veces el celular o el correo personal de quien administra la página—, ni
el vendedor legal ni el NIT de Yango, ni los instaladores de gas de la ANH (personas). La
dedup marca los parecidos (`resemblesHeldPlace`) y no fusiona nunca.
"""

from __future__ import annotations

import argparse
from pathlib import Path

from oct27_directories import facebook, facebook_nacional, yango
from oct27_geoportals import geoportal
from oct27_maps import osm, overture
from oct27_official import official
from oct27_restaurants import gamlp_restaurants


STEPS = {'overture': overture, 'osm': osm, 'official': official, 'yango': yango, 'facebook': facebook,
         'geoportal': geoportal, 'facebook_nacional': facebook_nacional,
         'gamlp_restaurants': gamlp_restaurants}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--deliveries', required=True, type=Path)
    parser.add_argument('steps', nargs='+', choices=[*STEPS, 'all'])
    args = parser.parse_args()
    for step in (list(STEPS) if 'all' in args.steps else args.steps):
        STEPS[step](args.deliveries)


if __name__ == '__main__':
    main()
