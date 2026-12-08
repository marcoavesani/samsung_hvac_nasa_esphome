# heating-curve-card

A Home Assistant card to edit a **weather compensation (heating) curve point by
point**, by dragging the points (or with the arrow keys).

Each point is an `input_number` that holds the flow temperature for a fixed
outdoor temperature. The card can also draw:

- the heat pump's own 2-point curve (e.g. Samsung EHS FSV 2011/2012/2021/2022,
  read with the `samsung_nasa_write` sensor platform), dashed;
- the band that the heat pump's offset can reach (offset min…max), shaded;
- the current operating point: outdoor temperature, the curve value and the
  flow target the unit is using.

Points outside the reachable band are shown in orange.

No dependencies, one file: `heating-curve-card.js`.

## Install

Settings → Dashboards → ⋮ → Resources → Add resource, type *JavaScript module*:

```
https://cdn.jsdelivr.net/gh/marcoavesani/samsung_hvac_nasa_esphome@<commit>/ha/heating-curve-card.js
```

Pin a commit: jsDelivr caches branches for up to 12 hours.

## Card configuration

```yaml
type: custom:heating-curve-card
title: Curva climatica
points:                       # x = outdoor °C, entity = flow °C (input_number)
  - { x: -10, entity: input_number.pdc_curva_m10 }
  - { x: -5,  entity: input_number.pdc_curva_m05 }
  - { x: 0,   entity: input_number.pdc_curva_p00 }
  - { x: 5,   entity: input_number.pdc_curva_p05 }
  - { x: 10,  entity: input_number.pdc_curva_p10 }
  - { x: 15,  entity: input_number.pdc_curva_p15 }
  - { x: 20,  entity: input_number.pdc_curva_p20 }
outdoor_entity: sensor.samsung_ac_outdoor_temperature            # optional
target_entity: sensor.pdc_curva_mandata_obiettivo                # optional, else interpolated
actual_entity: sensor.pompa_di_calore_e_ac_heatpump_water_law_temperature  # optional (NASA 0x427F)
base_curve:                                                      # optional
  cold_x: sensor.quadro_elettrico_pompa_di_calore_e_ac_fsv_2011_wl_outdoor_temp_cold_point
  warm_x: sensor.quadro_elettrico_pompa_di_calore_e_ac_fsv_2012_wl_outdoor_temp_warm_point
  cold_y: sensor.quadro_elettrico_pompa_di_calore_e_ac_fsv_2021_wl1_water_temp_cold_point
  warm_y: sensor.quadro_elettrico_pompa_di_calore_e_ac_fsv_2022_wl1_water_temp_warm_point
offset_min: input_number.pdc_fv_correzione_minima                # entity or number
offset_max: input_number.pdc_fv_correzione_massima               # entity or number
step: 0.5                     # snap step, default 0.5
y_min: 20                     # optional axis limits (auto otherwise)
y_max: 45
shift_buttons: true           # "shift whole curve" buttons, default true
```

Values are clamped to each `input_number`'s own min/max.

## Turning the curve into a Samsung water law offset

A Samsung EHS on weather curve only accepts a ±5 °C offset (NASA `0x4248`).
To follow a multi-point curve, Home Assistant computes the curve value at the
current outdoor temperature and sets the offset to the difference from the
unit's own 2-point curve. Two template sensors do it.

`sensor.pdc_curva_mandata_obiettivo` (flow °C on the custom curve):

```jinja
{% set xs = [-10, -5, 0, 5, 10, 15, 20] %}
{% set ys = [states('input_number.pdc_curva_m10'), states('input_number.pdc_curva_m05'),
             states('input_number.pdc_curva_p00'), states('input_number.pdc_curva_p05'),
             states('input_number.pdc_curva_p10'), states('input_number.pdc_curva_p15'),
             states('input_number.pdc_curva_p20')] | map('float', none) | list %}
{% set t = states('sensor.samsung_ac_outdoor_temperature') | float(none) %}
{% if t is none or none in ys %}{{ none }}
{% elif t <= xs[0] %}{{ ys[0] }}
{% elif t >= xs[-1] %}{{ ys[-1] }}
{% else %}{% set ns = namespace(v=none) %}{% for i in range(xs | length - 1) %}{% if ns.v is none and xs[i] <= t <= xs[i + 1] %}{% set ns.v = ys[i] + (ys[i + 1] - ys[i]) * (t - xs[i]) / (xs[i + 1] - xs[i]) %}{% endif %}{% endfor %}{{ ns.v | round(1) }}{% endif %}
```

`sensor.pdc_curva_correzione` (offset needed, °C):

```jinja
{% set f = 'sensor.quadro_elettrico_pompa_di_calore_e_ac_fsv_' %}
{% set x1 = states(f ~ '2011_wl_outdoor_temp_cold_point') | float(none) %}
{% set x2 = states(f ~ '2012_wl_outdoor_temp_warm_point') | float(none) %}
{% set y1 = states(f ~ '2021_wl1_water_temp_cold_point') | float(none) %}
{% set y2 = states(f ~ '2022_wl1_water_temp_warm_point') | float(none) %}
{% set t = states('sensor.samsung_ac_outdoor_temperature') | float(none) %}
{% set target = states('sensor.pdc_curva_mandata_obiettivo') | float(none) %}
{% if none in [x1, x2, y1, y2, t, target] or x2 <= x1 %}{{ none }}
{% else %}{% set line = y1 if t <= x1 else (y2 if t >= x2 else y1 + (y2 - y1) * (t - x1) / (x2 - x1)) %}{{ (target - line) | round(2) }}{% endif %}
```

An automation then writes `round(correction × 2) / 2` (plus any PV
modulation), limited to the offset min/max, to the `Water Law Offset` number,
only when it differs by at least 0.5 °C from the current value.
The curve can only move within ±5 °C of the unit's own curve: shift the
unit's FSV 2021/2022 if you need more room.
