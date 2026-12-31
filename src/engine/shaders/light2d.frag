#version 450
#extension GL_GOOGLE_include_directive : require
/* light2d.frag: 2D scene lighting (directional sun/moon + local point lights), dynamic cast shadows
   (either soft oval shapes or live sprite-inferred silhouettes sampled from V_WHO), directional sprite
   body & silhouette rim lighting, and atmospheric overworld effects over the composed SNES scene (tc0).

   Uniforms:
     i[0].xy : picture width, height in dots; i[0].z : shadow_style (0=oval, 1=sprite silhouette)
     i[1].x  : 0 = tc0/taux are dot-sized (DOTS_MAIN / DOTS_WHO); 1 = window/raster-sized
     i[1].y  : style: 0 = smooth native-res, 1 = pixel-locked (SNES dot grid)
     i[1].z  : lit_layers bitmask (bits 0..5 = BG1..BG4, Sprites, Backdrop)
     i[1].w  : shadow_layers bitmask
     i[2].x  : rim_layers bitmask
     i[2].y  : light_offset (word index in data.w), i[2].z : light_count
     i[2].w  : shadow_offset,                       i[3].x : shadow_count
     i[3].yz : presentation-only integer dot shake offset (shake_x, shake_y)
     i[3].w  : flags: bit 0 = dir_casts_shadows, bit 1 = debug_guides overlay
     i[4].xyz: shadow_softness, body_shade, contact_ao (fixed-point * 1000)
     i[5].xyzw: float bits for cloud_shadow, cloud_offset_x, cloud_offset_y, water_shimmer
     i[6].xyz : float bits for map_offset_x, map_offset_y, time_sec
     f[4].z  : dir_shadow_scale, f[4].w : shadow_length multiplier
     f[5].xyz: ambient RGB, f[5].w : screen_bright (0..1)
     f[6].x  : rim_strength, f[6].y : warmth_lift, f[6].zw : unit dir_x, dir_y toward sun/moon
     f[7].xyz: dir RGB, f[7].w : dir_intensity */
#include "common.glsl"
layout(location = 0) in vec2 v_t;
layout(location = 1) in vec2 v_p;
layout(location = 0) out vec4 o;

float wf(int idx) { return uintBitsToFloat(data.w[idx]); }

vec3 sample_scene(ivec2 last, ivec2 shake_dot, vec2 step_px)
{
    ivec2 size = textureSize(tc0, 0);
    if (u.i[1].x != 0) {
        ivec2 p = clamp(ivec2(gl_FragCoord.xy + vec2(shake_dot) * step_px), ivec2(0), size - 1);
        return texelFetch(tc0, p, 0).rgb;
    }
    ivec2 tlast = size - 1;
    vec2 t_pos = v_t + vec2(shake_dot) * u.f[4].xy;
    ivec2 k;
    vec2 w;
    sharp(t_pos, k, w);
    if ((w.x == 0.0 || w.x == 1.0) && (w.y == 0.0 || w.y == 1.0))
        return texelFetch(tc0, clamp(k - 1 + ivec2(w), ivec2(0), tlast), 0).rgb;
    vec3 acc = vec3(0.0);
    for (int j = 0; j < 2; j++)
        for (int i = 0; i < 2; i++)
            acc += texelFetch(tc0, clamp(k - 1 + ivec2(i, j), ivec2(0), tlast), 0).rgb * share(w, i, j);
    return acc;
}

uint decode_who(float wa)
{
    int id = int(floor(wa * 8.0 + 0.5)) - 1;
    return (id >= 0 && id < 6) ? (1u << uint(id)) : 0u;
}

uint layer_bit_at(ivec2 last, ivec2 dot_offset, vec2 step_px)
{
    ivec2 size = textureSize(taux, 0);
    float wa;
    if (u.i[1].x != 0) {
        ivec2 p = clamp(ivec2(gl_FragCoord.xy + vec2(dot_offset) * step_px), ivec2(0), size - 1);
        wa = texelFetch(taux, p, 0).a;
    } else {
        ivec2 p = clamp(ivec2(floor(v_t + vec2(dot_offset) * u.f[4].xy)), ivec2(0), size - 1);
        wa = texelFetch(taux, p, 0).a;
    }
    return decode_who(wa);
}

/* Samples scene colour at an arbitrary picture-dot coordinate `dot_pos` (used for emissive floor rune bloom). */
vec3 sample_scene_at(ivec2 last, vec2 dot_pos, vec2 step_px)
{
    ivec2 size = textureSize(tc0, 0);
    if (u.i[1].x != 0) {
        ivec2 p = clamp(ivec2(gl_FragCoord.xy + (dot_pos - v_p) * step_px), ivec2(0), size - 1);
        return texelFetch(tc0, p, 0).rgb;
    } else {
        ivec2 p = clamp(ivec2(floor(dot_pos * u.f[4].xy)), ivec2(0), size - 1);
        return texelFetch(tc0, p, 0).rgb;
    }
}

/* Samples V_WHO at an arbitrary picture-dot coordinate `dot_pos` (used for sprite-inferred shadows). */
float sprite_mask_at(ivec2 last, vec2 dot_pos, vec2 step_px, uint rim_mask)
{
    if (dot_pos.x < 0.0 || dot_pos.y < 0.0 || dot_pos.x > float(last.x) || dot_pos.y > float(last.y))
        return 0.0;
    ivec2 size = textureSize(taux, 0);
    float wa;
    if (u.i[1].x != 0) {
        ivec2 p = clamp(ivec2(gl_FragCoord.xy + (dot_pos - v_p) * step_px), ivec2(0), size - 1);
        wa = texelFetch(taux, p, 0).a;
    } else {
        ivec2 p = clamp(ivec2(floor(dot_pos * u.f[4].xy)), ivec2(0), size - 1);
        wa = texelFetch(taux, p, 0).a;
    }
    return ((decode_who(wa) & rim_mask) != 0u) ? 1.0 : 0.0;
}

/* Detects engraved crimson/red rune pigments on floor sigil art (excluding dark blue stone & bronze bars). */
float sigil_rune_mask(vec3 c)
{
    float redness = c.r - max(c.g, c.b);
    return smoothstep(0.14, 0.44, redness);
}

/* Samples floor rune emission at `dot_pos`, masking out sprite pixels (e.g. red hair) so only floor runes emit. */
float sigil_rune_at(ivec2 last, vec2 dot_pos, vec2 step_px, uint rim_mask)
{
    if (sprite_mask_at(last, dot_pos, step_px, rim_mask) > 0.5)
        return 0.0;
    return sigil_rune_mask(sample_scene_at(last, dot_pos, step_px));
}

/* Soft oval/teardrop projected shadow mask from one caster along unit shadow direction `sdir`. */
float caster_oval_shadow(vec2 pos, vec2 cpos, float rx, float ry, float shadow_len, float op,
                         vec2 sdir, float spread, float softness, int style)
{
    vec2 perp = vec2(-sdir.y, sdir.x);
    vec2 rel = pos - cpos;
    float along = dot(rel, sdir);
    float across = dot(rel, perp);
    if (along < -ry * 0.65 || along > shadow_len)
        return 0.0;

    float frac = clamp(along / max(shadow_len, 1.0), 0.0, 1.0);
    float tip = sqrt(max(1.0 - frac * frac, 0.0));
    float env = mix(1.0, spread, sin(frac * 1.5708)) * mix(1.0, tip, smoothstep(0.35, 0.95, frac));
    float half_w = max(rx * env, 0.5);
    float edge_x = abs(across) / half_w;
    float s_amt = clamp(softness, 0.05, 1.0);
    float soft = (style == 1) ? 0.07 : mix(0.08, 0.42, frac) * (0.45 + s_amt);
    float mask_x = 1.0 - smoothstep(1.0 - soft, 1.0 + soft * 0.45, edge_x);
    float mask_start = smoothstep(-ry * 0.65, ry * 0.15, along);
    float mask_end = 1.0 - smoothstep(0.80, 1.0, frac);
    return mask_x * mask_start * mask_end * op;
}

/* Sprite-inferred silhouette cast shadow: 2.5D oblique ground-plane projection pinned directly to cpos.y (feet).
   Every ground pixel `pos = cpos + u * base + along * sdir` maps back into the live character sprite in V_WHO. */
float caster_sprite_shadow(ivec2 last, vec2 pos, vec2 cpos, float rx, float ry, float h, float shadow_len,
                           float op, vec2 sdir, float spread, float softness, int style, vec2 step_px, uint rim_mask)
{
    vec2 rel = pos - cpos;
    float sy_abs = abs(sdir.y);
    float sy_sgn = (sdir.y >= 0.0) ? 1.0 : -1.0;
    /* Keep feet horizontal (1, 0) for overhead/underfoot/diagonal lights so shoes stay pinned 1:1 to the sprite;
       only near pure horizontal side-light (|sdir.y| < 0.55) smoothly tilt the baseline into ground depth
       so the determinant never collapses to zero. */
    float hblend = 1.0 - smoothstep(0.10, 0.55, sy_abs);
    vec2 base = vec2(mix(1.0, 0.0, hblend), -sy_sgn * sdir.x * 0.55 * hblend);
    float det = base.x * sdir.y - base.y * sdir.x;
    if (abs(det) < 0.05)
        return 0.0;

    float along = (base.x * rel.y - base.y * rel.x) / det;
    float across = (rel.x * sdir.y - rel.y * sdir.x) / det;
    if (along < -2.0 || along > shadow_len)
        return 0.0;

    float frac = clamp(along / max(shadow_len, 1.0), 0.0, 1.0);
    float scale_x = mix(1.0, spread, frac);
    float u = across / max(scale_x, 0.5);
    /* Clamp sampling box strictly to this actor's own sprite width so neighboring party sprites never bleed in */
    float max_u = rx + 1.5;
    if (abs(u) > max_u)
        return 0.0;

    /* cpos.y is the bottom edge of the soles, so cpos.y - 0.5 sits directly inside the lowest opaque shoe row */
    vec2 spr_pos = vec2(cpos.x + u, (cpos.y - 0.5) - frac * max(h - 0.5, 4.0));

    float hit;
    if (style == 1 || softness < 0.08) {
        hit = sprite_mask_at(last, spr_pos, step_px, rim_mask);
    } else {
        /* 5-tap soft penumbra filter that widens gently with distance from feet and shadow magnification */
        float mag = clamp(shadow_len / max(h, 8.0), 1.0, 3.0);
        float rad = mix(0.32, 1.10 + 0.25 * mag, frac) * (0.30 + softness * 1.10);
        hit  = sprite_mask_at(last, spr_pos, step_px, rim_mask) * 0.36;
        hit += sprite_mask_at(last, spr_pos + vec2( rad,  0.0), step_px, rim_mask) * 0.16;
        hit += sprite_mask_at(last, spr_pos + vec2(-rad,  0.0), step_px, rim_mask) * 0.16;
        hit += sprite_mask_at(last, spr_pos + vec2( 0.0,  rad), step_px, rim_mask) * 0.16;
        hit += sprite_mask_at(last, spr_pos + vec2( 0.0, -rad), step_px, rim_mask) * 0.16;
    }

    float mask_start = smoothstep(-2.0, 0.0, along);
    float mask_end = 1.0 - smoothstep(0.86, 1.0, frac);
    return hit * mask_start * mask_end * op;
}

float eval_caster_shadow(ivec2 last, vec2 pos, vec2 cpos, float rx, float ry, float h, float shadow_len,
                         float op, float kind, vec2 sdir, float spread, float softness,
                         int style, int shadow_style, vec2 step_px, uint rim_mask)
{
    if (shadow_style == 1 && kind < 0.5) {
        /* Near pure horizontal side-light (|sdir.y| -> 0), a flat 2D billboard's oblique projection
           flips sign across sdir.y = 0. Smoothly cross-fade into the rotation-invariant oval shadow
           through the horizontal crossing so moving battle lights never snap or break silhouettes. */
        float sprite_w = smoothstep(0.10, 0.34, abs(sdir.y));
        float s_spr = (sprite_w > 0.001)
                    ? caster_sprite_shadow(last, pos, cpos, rx, ry, h, shadow_len, op, sdir, spread, softness, style, step_px, rim_mask)
                    : 0.0;
        if (sprite_w >= 0.999)
            return s_spr;
        float s_ovl = caster_oval_shadow(pos, cpos, rx, ry, shadow_len, op, sdir, spread, softness, style);
        return mix(s_ovl, s_spr, sprite_w);
    }
    return caster_oval_shadow(pos, cpos, rx, ry, shadow_len, op, sdir, spread, softness, style);
}

/* Seamless periodic 2D value noise (tiles cleanly across wrapping world maps). */
float cloud_hash_wrap(vec2 c)
{
    return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453123);
}

float cloud_noise(vec2 p, vec2 period)
{
    vec2 i = floor(p);
    vec2 f = p - i;
    vec2 u2 = f * f * (3.0 - 2.0 * f);
    vec2 i0 = mod(i, period);
    vec2 i1 = i0 + vec2(1.0);
    if (i1.x >= period.x) i1.x -= period.x;
    if (i1.y >= period.y) i1.y -= period.y;
    float a = cloud_hash_wrap(i0);
    float b = cloud_hash_wrap(vec2(i1.x, i0.y));
    float c = cloud_hash_wrap(vec2(i0.x, i1.y));
    float d = cloud_hash_wrap(i1);
    return mix(mix(a, b, u2.x), mix(c, d, u2.x), u2.y);
}

/* Drifting soft cloud shadow density (0 = open sun, 1 = under billowy cloud bank), wrapping every 512 dots.
   Uses broad wind-swept cumulus banks (128x85 dot macro cells) with billowy sub-lobes and crisp sunlit gaps. */
float eval_cloud_shadow(vec2 world_p)
{
    vec2 sheared = vec2(world_p.x, world_p.y + world_p.x * (1.0 / 3.0));
    float n1 = cloud_noise(sheared * vec2(4.0 / 512.0, 6.0 / 512.0), vec2(4.0, 6.0));
    float n1w = n1 * 0.64;
    if (n1w <= 0.12)
        return 0.0;
    if (n1w >= 0.62)
        return 1.0;
    float n2 = cloud_noise(sheared * vec2(8.0 / 512.0, 12.0 / 512.0) + vec2(3.7, 5.1), vec2(8.0, 12.0));
    float n12 = n1w + n2 * 0.26;
    if (n12 <= 0.38)
        return 0.0;
    if (n12 >= 0.62)
        return 1.0;
    float n3 = cloud_noise(world_p * vec2(16.0 / 512.0, 24.0 / 512.0) + vec2(7.3, 1.9), vec2(16.0, 24.0));
    float n = n12 + n3 * 0.10;
    return smoothstep(0.48, 0.62, n);
}

/* Detects authentic SNES marine/river water pixels while rejecting royal-blue roofs (low G/B) and pale sky. */
bool is_water_dot(vec3 c)
{
    return (c.b >= 0.24 && c.b <= 0.88)
        && ((c.b - c.r) >= 0.14)
        && (c.g >= c.b * 0.44)
        && (c.g >= c.r + 0.03)
        && (c.r <= 0.50);
}

float water_cell_hash(vec2 cell)
{
    return fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453123);
}

/* Classic 16-bit 2-frame stepped specular glints on open water and shorelines.
   Locked to 1:1 world-space SNES dots at 10 FPS (6 frames per step @ 60 Hz):
   Frame 0: 1x1 dim sky-cyan pop -> Frame 1: 2x1 crisp white flash (or rare shoreline +) -> Off. */
vec2 eval_water_glint(ivec2 last, vec3 c, vec2 dot_p, vec2 map_off, vec2 step_px,
                      float t, float sun_open, float shimmer_amt)
{
    if (sun_open < 0.45 || !is_water_dot(c))
        return vec2(0.0);

    /* World-space integer SNES dot grid partitioned into wide staggered 18x14 glint cells
       so glints stay sparse and serene rather than peppering the ocean. Check cell hash,
       glint coordinates, and phase BEFORE sampling 4 neighbors to reject >99.9% of ocean pixels. */
    vec2 wp = floor(dot_p + map_off);
    float cell_h = 14.0;
    float cell_w = 18.0;
    float cy = floor(wp.y / cell_h);
    float stag = mod(cy, 2.0) * 9.0;
    float sx = wp.x + stag;
    float cx = floor(sx / cell_w);
    int lx = int(floor(sx - cx * cell_w));
    int ly = int(floor(wp.y - cy * cell_h));

    vec2 cid = vec2(cx, cy);
    float h0 = water_cell_hash(cid);
    /* Smooth quadratic density curve driven directly by shimmer_amt (0 = off, ~0.35 = sparse, 1.0 = lively). */
    float dens_curve = clamp(shimmer_amt, 0.0, 1.0);
    dens_curve = dens_curve * (0.30 + 0.70 * dens_curve);
    float max_density_cap = clamp(dens_curve * 0.92, 0.0, 0.95);
    if (h0 > max_density_cap)
        return vec2(0.0);

    float h1 = water_cell_hash(cid + vec2(17.3, 9.1));
    float h2 = water_cell_hash(cid + vec2(41.7, 23.9));
    int ax = 3 + int(floor(h1 * 11.0));
    int ay = 3 + int(floor(h2 * 8.0));

    bool near_glint = ((lx == ax || lx == ax + 1) && ly == ay) || (lx == ax && abs(ly - ay) == 1);
    if (!near_glint)
        return vec2(0.0);

    float h3 = water_cell_hash(cid + vec2(73.1, 59.3));
    int tick = int(floor(t * 10.0));
    float pace = mix(1.45, 0.75, clamp(shimmer_amt, 0.0, 1.0));

    int period_shore = max(int(floor((28.0 + h3 * 22.0) * pace)), 12);
    int ph_shore = (tick + int(floor(h0 * float(period_shore) * 3.0))) % period_shore;
    if (ph_shore < 0) ph_shore += period_shore;

    int period_open = max(int(floor((42.0 + h3 * 34.0) * pace)), 12);
    int ph_open = (tick + int(floor(h0 * float(period_open) * 3.0))) % period_open;
    if (ph_open < 0) ph_open += period_open;

    if (ph_shore > 1 && ph_open > 1)
        return vec2(0.0);

    /* Confirm contiguous water body (+ detect adjacent bright shoreline foam/sand bank). */
    const ivec2 offs[4] = ivec2[4](ivec2(2, 0), ivec2(-2, 0), ivec2(0, 2), ivec2(0, -2));
    int water_nbrs = 0;
    int shore_nbrs = 0;
    for (int k = 0; k < 4; k++) {
        vec3 nc = sample_scene_at(last, dot_p + vec2(offs[k]), step_px);
        if (is_water_dot(nc)) {
            water_nbrs++;
        } else if (dot(nc, vec3(0.299, 0.587, 0.114)) >= 0.40) {
            shore_nbrs++;
        }
    }
    if (water_nbrs < 2 && !(water_nbrs >= 1 && shore_nbrs >= 1))
        return vec2(0.0);

    bool is_shore = (shore_nbrs >= 1);
    float density_cap = clamp(dens_curve * (is_shore ? 0.92 : 0.46), 0.0, 0.95);
    if (h0 > density_cap)
        return vec2(0.0);

    int ph = is_shore ? ph_shore : ph_open;
    float bright_scale = mix(0.62, 1.0, clamp(shimmer_amt, 0.0, 1.0));
    if (ph == 0) {
        /* Frame 0: 1x1 step-on dim cyan glint */
        if (lx == ax && ly == ay)
            return vec2(0.36 * bright_scale, 0.0);
    } else if (ph == 1) {
        /* Frame 1: 2x1 peak specular flash (+ occasional 1-dot vertical wing on shoreline crests) */
        if ((lx == ax || lx == ax + 1) && ly == ay)
            return vec2(0.84 * bright_scale, 1.0);
        if (lx == ax && abs(ly - ay) == 1 && (is_shore ? (h1 < 0.34) : (h1 < 0.08)))
            return vec2(0.46 * bright_scale, 0.5);
    }
    return vec2(0.0);
}

bool point_in_unlit(vec2 p, int rect_off, int rect_cnt)
{
    for (int ri = 0; ri < rect_cnt; ri++) {
        int rb = rect_off + ri * 4;
        if (p.x >= wf(rb + 0) && p.x < wf(rb + 2) &&
            p.y >= wf(rb + 1) && p.y < wf(rb + 3))
            return true;
    }
    return false;
}

void main()
{
    ivec2 last = u.i[0].xy - 1;
    vec2 step_px = (u.i[1].x != 0)
        ? max(abs(vec2(dFdx(gl_FragCoord.x), dFdy(gl_FragCoord.y))) / max(fwidth(v_p), vec2(0.001)), vec2(1.0))
        : vec2(1.0);

    int shadow_style = u.i[0].z;
    int rect_off = u.i[0].w;
    int rect_cnt = u.i[4].w;

    bool in_unlit_ui = point_in_unlit(v_p, rect_off, rect_cnt);
    ivec2 shake_dot = in_unlit_ui ? ivec2(0) : u.i[3].yz;
    if (shake_dot.x != 0 || shake_dot.y != 0) {
        if (point_in_unlit(v_p + vec2(shake_dot), rect_off, rect_cnt)) {
            if (!point_in_unlit(v_p + vec2(float(shake_dot.x), 0.0), rect_off, rect_cnt))
                shake_dot.y = 0;
            else
                shake_dot = ivec2(0);
        }
    }
    vec2 base_p = v_p + vec2(shake_dot);

    vec3 col;
    uint layer_bit;
    if (u.i[1].x != 0 && (u.i[3].w & 8) != 0) {
        ivec2 size = textureSize(tc0, 0);
        ivec2 p = clamp(ivec2(gl_FragCoord.xy + vec2(shake_dot) * step_px), ivec2(0), size - 1);
        vec4 sr = texelFetch(tc0, p, 0);
        col = sr.rgb;
        layer_bit = decode_who(sr.a);
    } else {
        col = sample_scene(last, shake_dot, step_px);
        layer_bit = layer_bit_at(last, shake_dot, step_px);
    }

    int style = u.i[1].y;
    uint lit_mask = uint(u.i[1].z);
    uint shadow_mask = uint(u.i[1].w);
    uint rim_mask = uint(u.i[2].x);
    int light_off = u.i[2].y;
    int light_cnt = u.i[2].z;
    int shadow_off = u.i[2].w;
    int shadow_cnt = u.i[3].x;
    bool dir_casts = (u.i[3].w & 1) != 0;
    bool show_guides = (u.i[3].w & 2) != 0;
    bool has_rift_lens = (u.i[3].w & 4) != 0;

    float shadow_softness = clamp(float(u.i[4].x) * 0.001, 0.0, 1.0);
    float body_shade = clamp(float(u.i[4].y) * 0.001, 0.0, 1.0);
    float contact_ao = clamp(float(u.i[4].z) * 0.001, 0.0, 1.0);

    float cloud_shadow_amt = clamp(intBitsToFloat(u.i[5].x), 0.0, 1.0);
    vec2 cloud_offset = vec2(intBitsToFloat(u.i[5].y), intBitsToFloat(u.i[5].z));
    float water_shimmer_amt = clamp(intBitsToFloat(u.i[5].w), 0.0, 1.0);
    vec2 map_offset = vec2(intBitsToFloat(u.i[6].x), intBitsToFloat(u.i[6].y));
    float time_sec = intBitsToFloat(u.i[6].z);

    float dir_shadow_scale = max(u.f[4].z, 0.1);
    float shadow_len_mul = max(u.f[4].w, 0.2);
    float screen_bright = u.f[5].w;
    float rim_strength = u.f[6].x;
    float warmth_lift = u.f[6].y;
    vec2 dir_vec = u.f[6].zw;
    vec3 dir_col = u.f[7].xyz;
    float dir_intensity = u.f[7].w;

    vec2 pos = (style == 1) ? (floor(base_p) + 0.5) : base_p;

    /* 16-bit integer-snapped spacetime lensing ring (NSHVC_PLIGHT_RIFT_LENS):
       Bends only background tiles (BG1 | BG2 | BACKDROP) in a tight annular band outside
       the portal rim by 1-3 whole SNES dots at 15 FPS, never touching sprites, BG3 vortex,
       or UI boxes, and never blurring texels. */
    vec3 rift_rim_add = vec3(0.0);
    float rift_rim_darken = 1.0;
    if (has_rift_lens && !in_unlit_ui && (layer_bit & (1u | 2u | 32u)) != 0u) {
        vec2 dot_p = floor(base_p) + 0.5;
        float t15 = floor(time_sec * 15.0) / 15.0;
        for (int li = 0; li < light_cnt; li++) {
            int b = light_off + li * 16;
            int lflags = int(floor(wf(b + 10) + 0.5));
            if ((lflags & 128) == 0)
                continue;
            vec2 lpos = vec2(wf(b + 0), wf(b + 1));
            float radius = max(wf(b + 2), 0.001);
            float rim_r = clamp(wf(b + 3), 0.0, radius * 0.99);
            if (rim_r < 3.0)
                continue;
            float band_w = clamp(rim_r * 0.52 + 5.0, 8.5, 20.0);
            vec2 rel = dot_p - lpos;
            float d = length(rel);
            if (d <= rim_r + 0.25 || d >= rim_r + band_w)
                continue;

            float band_u = (d - rim_r) / band_w;
            float env = (1.0 - band_u) * (1.0 - band_u);
            float ang = atan(rel.y, rel.x);
            float wave = 0.65 + 0.35 * sin(ang * 3.0 - t15 * 5.2 + band_u * 4.5);
            float max_px = (rim_r > 12.0) ? 3.5 : 2.2;
            vec2 rdir = rel / max(d, 0.001);
            vec2 tdir = vec2(-rdir.y, rdir.x);
            vec2 raw_off = (rdir * 0.78 - tdir * 0.60) * (env * wave * max_px);
            ivec2 idisp = ivec2(round(raw_off));
            if (idisp.x != 0 || idisp.y != 0) {
                uint src_layer = layer_bit_at(last, idisp + shake_dot, step_px);
                if ((src_layer & (1u | 2u | 32u)) != 0u) {
                    col = sample_scene_at(last, base_p + vec2(idisp), step_px);
                }
            }

            /* Crisp 1-2 dot outer rift boundary compression + 15 FPS cyan/violet shear glints. */
            if (d < rim_r + 2.4) {
                float rim_band = (d < rim_r + 1.35) ? 1.0 : 0.45;
                rift_rim_darken = min(rift_rim_darken, 1.0 - rim_band * ((rim_r > 12.0) ? 0.34 : 0.22));
                float shear = sin(ang * 5.0 - t15 * 7.5);
                if (d < rim_r + 1.45 && shear > 0.58) {
                    vec3 glint_col = (sin(ang * 3.0 + t15 * 4.2) > 0.0)
                                   ? vec3(0.45, 1.0, 1.0)
                                   : vec3(0.46, 0.32, 1.0);
                    rift_rim_add += glint_col * ((rim_r > 12.0) ? 0.62 : 0.36);
                }
            }
        }
    }

    bool is_indoor_void = false;
    if (!in_unlit_ui && (layer_bit & lit_mask) != 0u && (lit_mask & 32u) == 0u && (layer_bit & rim_mask) == 0u) {
        float vmax = max(col.r, max(col.g, col.b));
        if (vmax < 0.115) {
            vec3 c0 = sample_scene_at(last, pos + vec2( 1.0,  0.0), step_px);
            vec3 c1 = sample_scene_at(last, pos + vec2(-1.0,  0.0), step_px);
            vec3 c2 = sample_scene_at(last, pos + vec2( 0.0,  1.0), step_px);
            vec3 c3 = sample_scene_at(last, pos + vec2( 0.0, -1.0), step_px);
            float dmax = max(max(length(c0 - col), length(c1 - col)),
                             max(length(c2 - col), length(c3 - col)));
            is_indoor_void = (dmax < 0.015);
        }
    }

    if (!in_unlit_ui && !is_indoor_void && (layer_bit & lit_mask) != 0u) {
        bool is_sprite = (layer_bit & rim_mask) != 0u;
        vec3 lin = pow(max(col, vec3(0.0)), vec3(2.2));
        vec3 total_light = u.f[5].xyz;
        vec3 glow_add = vec3(0.0);
        vec3 rim_add = vec3(0.0);
        vec3 emissive_add = vec3(0.0);

        bool recv_shadow = shadow_cnt > 0 && (layer_bit & shadow_mask) != 0u;

        /* Background architectural surface detail & 2D carved relief normal (zero on flat dark void).
           Neighbor gradient fetches are computed lazily only when a local light reaches this pixel. */
        float bg_detail = 0.0;
        float bg_refl = 0.0;
        vec2 bg_normal = vec2(0.0);
        float bg_edge = 0.0;
        bool have_bg_normal = false;
        if (!is_sprite) {
            float bg_max = max(col.r, max(col.g, col.b));
            bg_detail = smoothstep(0.075, 0.16, bg_max);
            if (bg_detail > 0.001) {
                float lin_peak = max(lin.r, max(lin.g, lin.b));
                float lin_luma = dot(lin, vec3(0.25, 0.45, 0.30));
                bg_refl = mix(lin_luma, lin_peak, 0.55) * bg_detail;
            }
        }

        /* 8-neighbor silhouette normal for crisp directional rim lighting on sprites */
        vec2 rim_normal = vec2(0.0);
        float rim_edge = 0.0;
        if (is_sprite && rim_strength > 0.001) {
            const ivec2 offs[8] = ivec2[8](
                ivec2(-1, 0), ivec2(1, 0), ivec2(0, -1), ivec2(0, 1),
                ivec2(-1,-1), ivec2(1,-1), ivec2(-1, 1), ivec2(1, 1)
            );
            vec2 grad = vec2(0.0);
            float outside = 0.0;
            for (int k = 0; k < 8; k++) {
                float w = (k < 4) ? 1.0 : 0.707;
                if (layer_bit_at(last, offs[k] + shake_dot, step_px) != layer_bit) {
                    grad += vec2(offs[k]) * w;
                    outside += w;
                }
            }
            if (outside < 0.01 && style == 0) {
                for (int k = 0; k < 4; k++) {
                    if (layer_bit_at(last, offs[k] * 2 + shake_dot, step_px) != layer_bit) {
                        grad += vec2(offs[k]) * 0.45;
                        outside += 0.45;
                    }
                }
            }
            float gl = length(grad);
            if (gl > 0.01) {
                rim_normal = grad / gl;
                rim_edge = clamp(outside * 0.55, 0.0, 1.0);
            }
        }

        /* Whole-body 2D directional shading normal & vertical height (0=feet, 1=head) for actor sprites */
        bool has_body_n = false;
        vec2 body_n = vec2(0.0);
        float body_v = 0.5;
        if (is_sprite && shadow_cnt > 0 && (body_shade > 0.001 || rim_strength > 0.001)) {
            float best_d2 = 1e9;
            for (int si = 0; si < shadow_cnt; si++) {
                int sb = shadow_off + si * 8;
                float kind = wf(sb + 6);
                if (kind > 0.5)
                    continue;
                vec2 cpos = vec2(wf(sb + 0), wf(sb + 1));
                float rx = max(wf(sb + 2), 4.0);
                float h = max(wf(sb + 4), 10.0);
                vec2 bcenter = vec2(cpos.x, cpos.y - h * 0.48);
                vec2 rel = (pos - bcenter) / vec2(rx * 1.45, h * 0.62);
                float d2 = dot(rel, rel);
                if (d2 < 1.35 && d2 < best_d2) {
                    best_d2 = d2;
                    float rl = length(rel);
                    body_n = rl > 0.05 ? (rel / max(rl, 1.0)) : vec2(0.0);
                    body_v = clamp((cpos.y - pos.y) / h, 0.0, 1.0);
                    has_body_n = true;
                }
            }
        }

        /* 0. Overworld Drifting Cloud Shadows (on terrain + grounded sprites; never BG3 clouds) */
        float cloud_mask = 0.0;
        if (cloud_shadow_amt > 0.001 && (layer_bit & (shadow_mask | rim_mask)) != 0u) {
            cloud_mask = eval_cloud_shadow(pos + cloud_offset);
        }

        /* 1. Directional Light (Sun / Moon / Sky) */
        float shadow_floor = 1.0;
        float cloud_block = clamp(cloud_mask * cloud_shadow_amt * 2.20, 0.0, 0.96);
        if (dir_intensity > 0.001) {
            float dir_vis = 1.0 - cloud_block;
            float dir_sh = 0.0;
            if (recv_shadow && dir_casts) {
                vec2 sdir = -dir_vec;
                for (int si = 0; si < shadow_cnt; si++) {
                    int sb = shadow_off + si * 8;
                    vec2 cpos = vec2(wf(sb + 0), wf(sb + 1));
                    float rx = max(wf(sb + 2), 1.0);
                    float ry = max(wf(sb + 3), 1.0);
                    float h = max(wf(sb + 4), 1.0);
                    float op = clamp(wf(sb + 5), 0.0, 1.0);
                    float kind = wf(sb + 6);
                    float slen = max(h * dir_shadow_scale * shadow_len_mul, 4.0);
                    float s = eval_caster_shadow(last, pos, cpos, rx, ry, h, slen, op, kind,
                                                 sdir, 0.96, shadow_softness, style, shadow_style, step_px, rim_mask);
                    dir_vis *= (1.0 - s);
                    dir_sh = max(dir_sh, s);
                }
            }
            float raw_shade = clamp(dot(body_n, dir_vec) * 0.55 + 0.72, 0.30, 1.22);
            float shade = has_body_n ? mix(1.0, raw_shade, body_shade) : 1.0;
            total_light += dir_col * (dir_intensity * dir_vis * shade);
            shadow_floor *= (1.0 - dir_sh * clamp(dir_intensity * 1.4, 0.0, 0.58));

            if (rim_edge > 0.01) {
                float facing = max(dot(rim_normal, dir_vec), 0.0);
                rim_add += dir_col * (facing * dir_intensity * (1.0 - cloud_block) * rim_strength * rim_edge * 0.55);
            }
        }

        /* 2. Local Lights: POINT (radial), SPOT (directional cone), and AREA (wide window/panel) */
        for (int li = 0; li < light_cnt; li++) {
            int b = light_off + li * 16;
            vec2 lpos = vec2(wf(b + 0), wf(b + 1));
            float radius = max(wf(b + 2), 0.001);
            int lflags = int(floor(wf(b + 10) + 0.5));
            int lshape = (lflags >> 4) & 3;
            bool floor_up = (lflags & 1) != 0;
            bool sigil_glow = (lflags & 4) != 0;
            bool bg_only = (lflags & 8) != 0;
            bool rim_only = (lflags & 64) != 0;
            bool rift_lens = (lflags & 128) != 0;
            if (bg_only && is_sprite)
                continue;
            if (rim_only && (!is_sprite || rim_edge <= 0.01))
                continue;
            if (rift_lens && (layer_bit & 4u) != 0u)
                continue;
            if (!floor_up && !sigil_glow && lshape != 2) {
                vec2 dl = lpos - pos;
                if (dot(dl, dl) >= radius * radius)
                    continue;
            }
            float inner = clamp(wf(b + 3), 0.0, radius * 0.99);
            vec3 lcol = vec3(wf(b + 4), wf(b + 5), wf(b + 6));
            float intensity = wf(b + 7);
            float falloff = max(wf(b + 8), 0.25);
            float casts = wf(b + 9);
            float shimmer = wf(b + 11);
            vec2 emit_dir = vec2(wf(b + 12), wf(b + 13));
            float cos_cone = clamp(wf(b + 14), 0.02, 0.996);
            float half_w = max(wf(b + 15), 0.0);

            /* LED-style emissive floor sigil lighting (NSHVC_PLIGHT_SIGIL_GLOW):
               NOT a radial point-light flood. Lights up ONLY the engraved rune strokes like recessed LED strips
               and radiates a localized multi-ring accent glow onto adjacent dark stone + subtle boot under-glow. */
            if (sigil_glow) {
                if (intensity <= 0.02)
                    continue;
                vec2 ed = vec2((pos.x - lpos.x) / radius, (pos.y - lpos.y) / (radius * 0.76));
                float re = length(ed);
                if (re >= 1.24)
                    continue;
                float sig_pulse = mix(1.0, clamp(shimmer, 0.75, 1.35), 0.55);
                float env = 1.0 - smoothstep(1.00, 1.24, re);

                if (!is_sprite) {
                    float core = sigil_rune_mask(col);
                    const vec2 d8[8] = vec2[8](
                        vec2( 1.0,  0.0), vec2(-1.0,  0.0), vec2( 0.0,  1.0), vec2( 0.0, -1.0),
                        vec2( 0.707,  0.707), vec2(-0.707,  0.707), vec2( 0.707, -0.707), vec2(-0.707, -0.707)
                    );
                    const vec2 d8r[8] = vec2[8](
                        vec2( 0.924,  0.383), vec2(-0.924,  0.383), vec2( 0.924, -0.383), vec2(-0.924, -0.383),
                        vec2( 0.383,  0.924), vec2(-0.383,  0.924), vec2( 0.383, -0.924), vec2(-0.383, -0.924)
                    );
                    float ring1 = 0.0;
                    float ring2 = 0.0;
                    float ring3 = 0.0;
                    for (int k = 0; k < 8; k++) {
                        ring1 += sigil_rune_at(last, pos + d8[k]  * 1.5, step_px, rim_mask);
                        ring2 += sigil_rune_at(last, pos + d8r[k] * 3.6, step_px, rim_mask);
                        ring3 += sigil_rune_at(last, pos + d8[k]  * 6.8, step_px, rim_mask);
                    }
                    ring1 *= 0.125;
                    ring2 *= 0.125;
                    ring3 *= 0.125;

                    float bleed = ring1 * 0.85 + ring2 * 0.50 + ring3 * 0.22;
                    vec3 hot_led = mix(lcol, vec3(1.0, 0.80, 0.90), 0.56);
                    float str = intensity * 0.52 * sig_pulse * env;
                    /* Crisp LED filament core + soft radiating accent halo */
                    emissive_add += (hot_led * (core * 1.25) + lcol * (bleed * 0.92)) * str;
                    /* Localized colored LED bounce onto immediately adjacent stone bevels */
                    total_light += lcol * (bleed * 0.65 * str);
                } else if (floor_up && re < 1.05) {
                    /* Subtle upward LED floor accent bounce on boots / lower cloak hem only */
                    float sprite_env = 1.0 - smoothstep(0.75, 1.05, re);
                    float foot_w = has_body_n ? pow(1.0 - smoothstep(0.0, 0.58, body_v), 1.45) : 0.25;
                    float acc = intensity * 0.28 * sig_pulse * sprite_env * foot_w;
                    total_light += lcol * acc;
                    if (rim_edge > 0.01) {
                        float bot_face = max(rim_normal.y, 0.0);
                        rim_add += mix(lcol, vec3(1.0, 0.75, 0.86), 0.25) * (bot_face * acc * rim_strength * rim_edge * 0.95);
                    }
                }
                continue;
            }

            vec2 tang = vec2(-emit_dir.y, emit_dir.x);
            vec2 eff_lpos = lpos;
            float shape_mask = 1.0;

            if (lshape == 2) {
                /* AREA window/panel emitter: projects forward along emit_dir from a line aperture
                   of width 2*half_w into a soft trapezoidal pool with zero backward wall spill. */
                vec2 rel = pos - lpos;
                float fwd = dot(rel, emit_dir);
                if (fwd < -9.5)
                    continue;
                float lat = dot(rel, tang);
                float lat_clamped = clamp(lat, -half_w, half_w);
                eff_lpos = lpos + tang * lat_clamped;
                float tan_cone = sqrt(max(1.0 - cos_cone * cos_cone, 0.0)) / max(cos_cone, 0.08);
                float beam_hw = half_w + max(fwd, 0.0) * tan_cone;
                float edge_soft = max(6.0, 0.16 * max(fwd, 0.0) + half_w * 0.18);
                float glass_w = smoothstep(-9.0, 2.0, fwd);
                float side_w = 1.0 - smoothstep(beam_hw - edge_soft * 0.55, beam_hw + edge_soft * 0.65, abs(lat));
                shape_mask = glass_w * side_w;
                if (shape_mask <= 0.001)
                    continue;
            }

            vec2 to_light = eff_lpos - pos;
            float d = length(to_light);

            if (lshape == 1) {
                /* SPOT directional cone emitter (wall sconce, lamp shade, doorway shaft):
                   soft cone beam along emit_dir plus a tight local fixture glow at the source. */
                if (d >= radius)
                    continue;
                vec2 from_light = (d > 0.001) ? (-to_light / d) : emit_dir;
                float cd = dot(from_light, emit_dir);
                float cos_inner = mix(cos_cone, 1.0, 0.36);
                float cone_w = smoothstep(cos_cone, cos_inner, cd);
                float bulb_halo = (1.0 - smoothstep(0.0, max(inner * 1.15, 5.0), d)) * 0.45;
                shape_mask = max(cone_w, bulb_halo);
                if (shape_mask <= 0.001)
                    continue;
            }

            /* Upward architectural bounce from floor-level lights (NSHVC_PLIGHT_FLOOR_UP) onto tall stone
               pillars, arches, and walls above the flame: strongly bottom-lit and zero on empty dark void. */
            if (floor_up && !is_sprite && bg_detail > 0.001 && intensity > 0.02) {
                float bounce_r = radius * 3.20;
                if (d < bounce_r && d > 1.0) {
                    float up_dy = lpos.y - pos.y; /* positive above the flame */
                    float above_w = smoothstep(-10.0, 16.0, up_dy);
                    if (above_w > 0.001) {
                        if (!have_bg_normal) {
                            vec3 sr = sample_scene_at(last, pos + vec2( 1.0,  0.0), step_px);
                            vec3 sl = sample_scene_at(last, pos + vec2(-1.0,  0.0), step_px);
                            vec3 sd = sample_scene_at(last, pos + vec2( 0.0,  1.0), step_px);
                            vec3 su = sample_scene_at(last, pos + vec2( 0.0, -1.0), step_px);
                            vec2 g = vec2(dot(sl - sr, vec3(0.299, 0.587, 0.114)),
                                          dot(su - sd, vec3(0.299, 0.587, 0.114)));
                            float gl = length(g);
                            if (gl > 0.005) {
                                bg_normal = g / gl;
                                bg_edge = clamp(gl * 4.5, 0.0, 1.0);
                            }
                            have_bg_normal = true;
                        }
                        vec2 bdir = to_light / d;
                        float dist_w = pow(clamp(1.0 - d / bounce_r, 0.0, 1.0), 1.45);
                        float height_w = exp(-max(up_dy, 0.0) / max(radius * 1.65, 24.0));
                        /* Favor underside/facing stone relief edges so moldings & pillar bases look bottom-lit */
                        float relief = mix(0.60, 1.55, clamp(dot(bg_normal, bdir) * 0.5 + 0.5, 0.0, 1.0) * bg_edge
                                                       + (1.0 - bg_edge) * 0.35);
                        float bottom_rim = max(dot(bg_normal, normalize(bdir + vec2(0.0, 0.90))), 0.0) * bg_edge;
                        float flick = mix(1.0, clamp(shimmer, 0.72, 1.38), 0.45);
                        float b_amt = intensity * dist_w * height_w * above_w * flick * shape_mask;
                        /* Reflect off carved stone luminance so dark walls/pillars pick up rich blue under-glow */
                        emissive_add += lcol * (bg_refl * (relief * 1.55 + bottom_rim * 1.15) * b_amt * 1.25);
                    }
                }
            }

            if (d >= radius)
                continue;
            if (rift_lens && is_sprite && d < inner + 2.0)
                continue;

            float t = clamp((d - inner) / max(radius - inner, 0.001), 0.0, 1.0);
            float att = pow(1.0 - t * t, falloff) * shape_mask;

            if (rim_only) {
                if (d > 0.5) {
                    vec2 ldir = to_light / d;
                    float facing = pow(max(dot(rim_normal, ldir), 0.0), 1.65);
                    float upper_fade = has_body_n ? smoothstep(0.28, 0.88, body_v) : 1.0;
                    float flick_delta = shimmer - 1.0;
                    float edge_ripple = 1.0 + 0.26 * flick_delta * sin(pos.x * 0.42 + pos.y * 0.35 + shimmer * 6.2831);
                    float rim_mod = max(shimmer * edge_ripple, 0.20);
                    float crisp_edge = pow(rim_edge, 1.75);
                    vec3 rim_col = mix(lcol, vec3(0.75, 0.90, 1.0), clamp(flick_delta * 0.25, 0.0, 0.22));
                    rim_add += rim_col * (facing * upper_fade * intensity * att * rim_strength * crisp_edge * 0.62 * rim_mod);
                }
                continue;
            }

            /* Cast shadows projected away from this light onto shadow_layers */
            float vis = 1.0;
            float pt_sh = 0.0;
            if (recv_shadow && casts > 0.5) {
                for (int si = 0; si < shadow_cnt; si++) {
                    int sb = shadow_off + si * 8;
                    vec2 cpos = vec2(wf(sb + 0), wf(sb + 1));
                    float rx = max(wf(sb + 2), 1.0);
                    float ry = max(wf(sb + 3), 1.0);
                    float h = max(wf(sb + 4), 1.0);
                    float op = clamp(wf(sb + 5), 0.0, 1.0);
                    float kind = wf(sb + 6);

                    /* For AREA windows, project shadows from the nearest point along the window pane */
                    vec2 sh_orig = lpos;
                    if (lshape == 2) {
                        float clat = clamp(dot(cpos - lpos, tang), -half_w * 0.85, half_w * 0.85);
                        sh_orig = lpos + tang * clat;
                    }
                    vec2 lc = cpos - sh_orig;
                    float dist_lc = length(lc);
                    if (dist_lc < 4.0 || dist_lc >= radius * 1.15)
                        continue;

                    /* Smoothly recede a caster's radial shadow when a light passes directly over their feet
                       so spell explosions on top of a fighter never whip 180 deg or pop out abruptly. */
                    float near_fade = smoothstep(5.5, 22.0, dist_lc);
                    float eff_op = op * near_fade;
                    if (eff_op <= 0.004)
                        continue;

                    vec2 sdir = lc / dist_lc;
                    /* Real point-light perspective: closer casters intercept a wider cone of rays, casting
                       dramatically longer and broader looming shadows; distant casters cast compact shadows. */
                    float near_ratio = clamp(42.0 / max(dist_lc, 16.0), 0.35, 2.60);
                    float prox = clamp(1.0 - dist_lc / max(radius, 1.0), 0.0, 1.0);
                    float shadow_len = h * clamp(0.62 + near_ratio * (0.64 + 0.32 * prox), 0.75, 2.75) * shadow_len_mul;
                    float spread = (lshape == 2)
                                 ? clamp(1.0 + (shadow_len / max(dist_lc + half_w, 18.0)) * 0.32, 1.02, 1.55)
                                 : clamp(1.0 + (shadow_len / max(dist_lc, 16.0)) * 0.56, 1.10, 2.15);
                    float s = eval_caster_shadow(last, pos, cpos, rx, ry, h, shadow_len, eff_op, kind,
                                                 sdir, spread, shadow_softness, style, shadow_style, step_px, rim_mask);
                    vis *= (1.0 - s);
                    pt_sh = max(pt_sh, s);
                }
            }

            vec2 ldir = d > 0.5 ? (to_light / d) : vec2(0.0, 1.0);
            float shade = 1.0;
            if (has_body_n) {
                if (floor_up) {
                    /* Floor-level up-lighting: light rays graze upward from the ground onto
                       boots, legs, lower cape hem, and chin while leaving the upper crown/shoulders dark. */
                    vec2 up_ldir = normalize(ldir + vec2(0.0, 1.15));
                    float dir_term = clamp(dot(body_n, up_ldir) * 0.60 + 0.56, 0.12, 1.30);
                    float up_grad = mix(1.92, 0.14, pow(smoothstep(0.02, 0.88, body_v), 0.85));
                    float raw_up = clamp(dir_term * up_grad, 0.10, 1.95);
                    shade = mix(1.0, raw_up, clamp(body_shade * 1.35, 0.0, 1.0));
                } else {
                    float raw_shade = clamp(dot(body_n, ldir) * 0.58 + 0.72, 0.28, 1.25);
                    shade = mix(1.0, raw_shade, body_shade);
                }
            }

            total_light += lcol * (intensity * att * vis * shade);
            float haze_att = is_sprite ? (att * att * att) : (att * att * att * mix(att * att, 1.0, bg_detail));
            if (!rift_lens) {
                glow_add += lcol * (intensity * haze_att * vis * warmth_lift * 0.12);
            }
            /* Albedo-neutral carved stone reflection for local lights (e.g. warm altar fire kissing cold
               blue-slate stone pillars facing the statue without fogging up empty black void). */
            if (!is_sprite && bg_detail > 0.001 && !floor_up && d > 1.0) {
                if (!have_bg_normal) {
                    vec3 sr = sample_scene_at(last, pos + vec2( 1.0,  0.0), step_px);
                    vec3 sl = sample_scene_at(last, pos + vec2(-1.0,  0.0), step_px);
                    vec3 sd = sample_scene_at(last, pos + vec2( 0.0,  1.0), step_px);
                    vec3 su = sample_scene_at(last, pos + vec2( 0.0, -1.0), step_px);
                    vec2 g = vec2(dot(sl - sr, vec3(0.299, 0.587, 0.114)),
                                  dot(su - sd, vec3(0.299, 0.587, 0.114)));
                    float gl = length(g);
                    if (gl > 0.005) {
                        bg_normal = g / gl;
                        bg_edge = clamp(gl * 4.5, 0.0, 1.0);
                    }
                    have_bg_normal = true;
                }
                float face = clamp(dot(bg_normal, ldir), 0.0, 1.0) * bg_edge;
                float flick = mix(1.0, clamp(shimmer, 0.75, 1.35), 0.40);
                float stone_str = intensity * att * vis * flick * (0.30 + 0.78 * face);
                emissive_add += lcol * (bg_refl * stone_str * (0.45 + warmth_lift * 1.25));
            }
            float sh_reach = smoothstep(0.02, 0.30, att * intensity);
            shadow_floor *= (1.0 - pt_sh * sh_reach * 0.78);

            if (rim_edge > 0.01 && d > 0.5) {
                vec2 rim_ldir = floor_up ? normalize(ldir + vec2(0.0, 1.10)) : ldir;
                float facing = max(dot(rim_normal, rim_ldir), 0.0);
                if (floor_up) {
                    /* Catch bottom-facing edges (boots, cape hem, underside of arms/chin) strongly */
                    facing = max(facing, max(rim_normal.y, 0.0) * 0.88);
                }
                /* Flickering/shimmering light sources drive a live dancing specular reflection along the rim */
                float flick_delta = shimmer - 1.0;
                float edge_ripple = 1.0 + 0.28 * flick_delta * sin(pos.x * 0.45 + pos.y * 0.38 + shimmer * 6.2831);
                float rim_mod = max(shimmer * edge_ripple, 0.15);
                if (floor_up && has_body_n) {
                    rim_mod *= mix(1.65, 0.35, smoothstep(0.08, 0.90, body_v));
                }
                vec3 rim_col = mix(lcol, vec3(1.0), clamp(flick_delta * 0.42 + (floor_up ? 0.22 : 0.0), 0.0, 0.58));
                rim_add += rim_col * (facing * intensity * att * rim_strength * rim_edge * 0.72 * rim_mod);
            }
        }

        /* Subtle grounded contact occlusion directly beneath shadow casters */
        if (recv_shadow) {
            float ao = 1.0;
            if (contact_ao > 0.001) {
                for (int si = 0; si < shadow_cnt; si++) {
                    int sb = shadow_off + si * 8;
                    vec2 cpos = vec2(wf(sb + 0), wf(sb + 1));
                    float rx = max(wf(sb + 2), 1.0);
                    float ry = max(wf(sb + 3), 1.0);
                    vec2 dp = pos - cpos;
                    if (abs(dp.x) >= rx * 1.15 || abs(dp.y) >= ry * 1.15)
                        continue;
                    float op = clamp(wf(sb + 5), 0.0, 1.0);
                    vec2 rel = dp / vec2(rx, ry);
                    float cd = length(rel);
                    if (cd < 1.15) {
                        float soft = (style == 1) ? 0.08 : 0.42;
                        float m = 1.0 - smoothstep(1.0 - soft, 1.15, cd);
                        ao *= (1.0 - m * op * contact_ao);
                    }
                }
            }
            total_light *= ao * shadow_floor;
        }

        /* Apply cool atmospheric cloud-shadow tint across terrain and grounded sprites (linear-space calibrated) */
        if (cloud_mask > 0.001) {
            float cstr = clamp(cloud_mask * cloud_shadow_amt * 1.85, 0.0, 0.92);
            vec3 cloud_tint = mix(vec3(1.0), vec3(0.22, 0.30, 0.46), cstr);
            total_light *= cloud_tint;
        }

        /* Classic 16-bit 2-frame stepped specular glints on sunlit water & shorelines (dimmed under clouds) */
        if (water_shimmer_amt > 0.001 && !is_sprite && (layer_bit & shadow_mask) != 0u) {
            float sun_open = clamp(1.0 - cloud_mask * cloud_shadow_amt * 2.20, 0.06, 1.0);
            vec2 glint = eval_water_glint(last, col, floor(base_p) + 0.5, map_offset, step_px,
                                          time_sec, sun_open, water_shimmer_amt);
            if (glint.x > 0.001) {
                vec3 sun_tint = (dir_intensity > 0.05) ? dir_col : vec3(0.85, 0.95, 1.0);
                vec3 dim_col = mix(vec3(0.55, 0.88, 1.0), sun_tint, 0.24);
                vec3 peak_col = mix(vec3(0.95, 0.99, 1.0), sun_tint, 0.22);
                vec3 gcol = mix(dim_col, peak_col, glint.y);
                float light_gate = clamp(max(total_light.r, max(total_light.g, total_light.b)), 0.25, 1.15);
                emissive_add += gcol * (glint.x * sun_open * light_gate);
            }
        }

        vec3 base_lit = lin * total_light + glow_add * screen_bright;
        /* Smooth highlight rolloff above 0.85 so warm bright lights stay luminous without harsh clipping */
        vec3 over = max(base_lit - vec3(0.85), vec3(0.0));
        vec3 lit = min(base_lit, vec3(0.85)) + (0.15 * over) / (over + vec3(0.15));
        /* Blend directional & flickering rim reflections after base rolloff so shimmer pops cleanly on edges */
        vec3 rim_term = rim_add * screen_bright;
        lit = lit + rim_term * (1.0 - lit * 0.35);
        /* Blend LED-style emissive floor runes & crisp rift rim shear glints cleanly in linear light */
        vec3 fx_term = (emissive_add + rift_rim_add) * screen_bright;
        lit = lit * rift_rim_darken + fx_term * (1.0 - lit * 0.22);
        col = pow(clamp(lit, 0.0, 1.0), vec3(1.0 / 2.2));

        /* Subtle 8-bit dither in smooth mode to eliminate banding in dark twilight gradients */
        if (style == 0) {
            float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) - 0.5;
            col = clamp(col + grain / 255.0 * smoothstep(0.005, 0.03, col), 0.0, 1.0);
        }
    }

    /* Dev debug guides overlay (toggled with F10 or Dev Tools -> GUIDES):
       crisp screen-space hairlines showing point light centers & radii, shadow caster foot anchors & boxes,
       directional sun/moon compass, and unlit UI rectangle masks. Zero cost when disabled. */
    if (show_guides) {
        float px = clamp(max(fwidth(v_p.x), fwidth(v_p.y)), 0.12, 1.0);
        float lw = max(px * 1.15, 0.26);

        /* 1. Unlit UI mask rectangles (dashed magenta outline) */
        for (int ri = 0; ri < rect_cnt; ri++) {
            int rb = rect_off + ri * 4;
            float rx0 = wf(rb + 0), ry0 = wf(rb + 1);
            float rx1 = wf(rb + 2), ry1 = wf(rb + 3);
            if (v_p.x >= rx0 - lw && v_p.x <= rx1 + lw && v_p.y >= ry0 - lw && v_p.y <= ry1 + lw) {
                float d_edge = min(min(abs(v_p.x - rx0), abs(v_p.x - rx1)),
                                   min(abs(v_p.y - ry0), abs(v_p.y - ry1)));
                if (d_edge < lw * 1.1) {
                    float dash = fract((v_p.x + v_p.y) * 0.22);
                    if (dash < 0.55)
                        col = mix(col, vec3(1.0, 0.35, 0.85), 0.72);
                }
            }
        }

        /* 2. Shadow casters: foot anchor baseline + center tick + dashed sprite bounding box */
        for (int si = 0; si < shadow_cnt; si++) {
            int sb = shadow_off + si * 8;
            vec2 cpos = vec2(wf(sb + 0), wf(sb + 1));
            float rx = max(wf(sb + 2), 1.0);
            float h = max(wf(sb + 4), 1.0);
            float kind = wf(sb + 6);
            vec3 gcol = (kind < 0.5) ? vec3(0.22, 0.96, 1.0) : vec3(0.66, 0.96, 0.34);

            float x0 = cpos.x - rx, x1 = cpos.x + rx;
            float y0 = cpos.y - h,  y1 = cpos.y;
            if (v_p.x >= x0 - 3.0 && v_p.x <= x1 + 3.0 && v_p.y >= y0 - 3.0 && v_p.y <= y1 + 3.0) {
                /* Dashed bounding box */
                if (v_p.x >= x0 - lw && v_p.x <= x1 + lw && v_p.y >= y0 - lw && v_p.y <= y1 + lw) {
                    float d_box = min(min(abs(v_p.x - x0), abs(v_p.x - x1)),
                                      min(abs(v_p.y - y0), abs(v_p.y - y1)));
                    if (d_box < lw * 0.95 && fract((v_p.x + v_p.y) * 0.28) < 0.52)
                        col = mix(col, gcol, 0.45);
                }
                /* Solid foot baseline along y = cpos.y */
                if (v_p.x >= x0 && v_p.x <= x1 && abs(v_p.y - y1) < lw * 1.1)
                    col = mix(col, gcol, 0.78);
                /* Foot center cross tick */
                vec2 df = abs(v_p - cpos);
                if ((df.x < 2.2 && df.y < lw * 1.15) || (df.y < 2.2 && df.x < lw * 1.15))
                    col = mix(col, vec3(1.0), 0.90);
            }
        }

        /* 3. Local lights: POINT (rings+crosshair), SPOT (cone+arrow), AREA (window bar+beam+arrow) */
        for (int li = 0; li < light_cnt; li++) {
            int b = light_off + li * 16;
            vec2 lpos = vec2(wf(b + 0), wf(b + 1));
            float radius = max(wf(b + 2), 0.001);
            float inner = clamp(wf(b + 3), 0.0, radius * 0.99);
            vec3 lcol = vec3(wf(b + 4), wf(b + 5), wf(b + 6));
            float casts = wf(b + 9);
            int lflags = int(floor(wf(b + 10) + 0.5));
            int lshape = (lflags >> 4) & 3;
            vec2 emit_dir = vec2(wf(b + 12), wf(b + 13));
            float cos_cone = clamp(wf(b + 14), 0.02, 0.996);
            float half_w = max(wf(b + 15), 0.0);

            vec2 dp = v_p - lpos;
            float d = length(dp);
            if (d > radius + half_w + lw * 3.0)
                continue;

            /* Bright normalized marker color so deep orange/blue lights stay vivid as hairlines */
            float lmax = max(max(lcol.r, lcol.g), max(lcol.b, 0.01));
            vec3 mcol = mix(lcol / lmax, vec3(1.0), 0.24);
            bool is_core_sub = (lflags & (2 | 64)) != 0;
            if (is_core_sub)
                continue;

            if (lshape == 0) {
                /* POINT: Outer radius dashed ring */
                float dr_out = abs(d - radius);
                if (dr_out < lw * 1.05) {
                    float segs = is_core_sub ? 20.0 : clamp(floor(radius * 0.42), 18.0, 48.0);
                    float ang = atan(dp.y, dp.x) / 6.2831853 + 0.5;
                    if (fract(ang * segs) < (is_core_sub ? 0.35 : 0.50))
                        col = mix(col, mcol, is_core_sub ? 0.22 : 0.46);
                }

                /* Inner radius crisp dotted ring (primary lights only) */
                if (!is_core_sub && inner > 1.5) {
                    float dr_in = abs(d - inner);
                    if (dr_in < lw * 0.95) {
                        float ang = atan(dp.y, dp.x) / 6.2831853 + 0.5;
                        if (fract(ang * 16.0) < 0.62)
                            col = mix(col, mcol, 0.62);
                    }
                }

                /* Center crosshair + diamond marker */
                float arm = is_core_sub ? 1.8 : 4.2;
                vec2 adp = abs(dp);
                if (adp.x <= arm + lw && adp.y <= arm + lw) {
                    bool in_halo = !is_core_sub &&
                                   ((adp.x < arm + lw && adp.y < lw * 2.1) ||
                                    (adp.y < arm + lw && adp.x < lw * 2.1));
                    if (in_halo)
                        col *= 0.45;
                    float dm = adp.x + adp.y;
                    if (!is_core_sub && abs(dm - 2.4) < lw * 1.1)
                        col = mix(col, mcol, 0.88);
                    if ((adp.x < arm && adp.y < lw * 1.05) || (adp.y < arm && adp.x < lw * 1.05))
                        col = mix(col, mcol, is_core_sub ? 0.50 : 0.95);
                    if (!is_core_sub && d < max(lw * 1.6, 0.75))
                        col = vec3(1.0);
                }
            } else {
                /* SPOT (1) or AREA (2) directional guide */
                vec2 tang = vec2(-emit_dir.y, emit_dir.x);
                float sin_cone = sqrt(max(1.0 - cos_cone * cos_cone, 0.0));
                vec2 ray_p = emit_dir * cos_cone + tang * sin_cone;
                vec2 ray_m = emit_dir * cos_cone - tang * sin_cone;
                float fwd = dot(dp, emit_dir);
                float lat = dot(dp, tang);

                {
                    /* Dashed side cone/beam rays */
                    vec2 orig_p = lpos + tang * (lshape == 2 ? half_w : 0.0);
                    vec2 orig_m = lpos - tang * (lshape == 2 ? half_w : 0.0);
                    vec2 dp_p = v_p - orig_p;
                    vec2 dp_m = v_p - orig_m;
                    float pr_p = dot(dp_p, ray_p);
                    float pe_p = abs(dp_p.x * (-ray_p.y) + dp_p.y * ray_p.x);
                    float pr_m = dot(dp_m, ray_m);
                    float pe_m = abs(dp_m.x * (-ray_m.y) + dp_m.y * ray_m.x);
                    if ((pr_p >= 0.0 && pr_p <= radius && pe_p < lw * 1.05 && fract(pr_p * 0.22) < 0.55) ||
                        (pr_m >= 0.0 && pr_m <= radius && pe_m < lw * 1.05 && fract(pr_m * 0.22) < 0.55)) {
                        col = mix(col, mcol, 0.58);
                    }

                    /* Dashed outer reach arc within the beam */
                    vec2 eff_g = (lshape == 2) ? (lpos + tang * clamp(lat, -half_w, half_w)) : lpos;
                    float dg = length(v_p - eff_g);
                    if (abs(dg - radius) < lw * 1.05 && fwd >= 0.0) {
                        bool in_beam = (lshape == 1)
                                     ? (d > 0.5 && dot(dp / d, emit_dir) >= cos_cone)
                                     : (abs(lat) <= half_w + fwd * (sin_cone / max(cos_cone, 0.08)) + 1.0);
                        if (in_beam) {
                            float segs = clamp(floor(radius * 0.40), 16.0, 44.0);
                            float ang = atan(dp.y, dp.x) / 6.2831853 + 0.5;
                            if (fract(ang * segs) < 0.50)
                                col = mix(col, mcol, 0.48);
                        }
                    }

                    /* Direction arrow pointing along emit_dir */
                    float alen = clamp(radius * 0.28, 10.0, 18.0);
                    if (fwd >= 0.0 && fwd <= alen && abs(lat) < lw * 1.15)
                        col = mix(col, mcol, 0.92);
                    vec2 dt = v_p - (lpos + emit_dir * alen);
                    float back = dot(dt, -emit_dir);
                    float side = abs(dot(dt, tang));
                    if (back >= 0.0 && back <= 4.2 && abs(side - back * 0.60) < lw * 1.15)
                        col = mix(col, vec3(1.0), 0.92);

                    if (lshape == 2) {
                        /* AREA: Crisp glowing aperture bar with bright end-caps */
                        if (abs(lat) <= half_w + lw * 1.5 && abs(fwd) < lw * 2.5)
                            col *= 0.48;
                        if (abs(lat) <= half_w + lw && abs(fwd) < lw * 1.55)
                            col = mix(col, mcol, 0.96);
                        if ((abs(abs(lat) - half_w) < 1.3 && abs(fwd) < 2.6) || d < max(lw * 1.7, 0.9))
                            col = vec3(1.0);
                    } else {
                        /* SPOT: Center crosshair + diamond marker */
                        vec2 adp = abs(dp);
                        if (adp.x <= 4.2 + lw && adp.y <= 4.2 + lw) {
                            float dm = adp.x + adp.y;
                            if (abs(dm - 2.4) < lw * 1.1)
                                col = mix(col, mcol, 0.90);
                            if ((adp.x < 4.0 && adp.y < lw * 1.05) || (adp.y < 4.0 && adp.x < lw * 1.05))
                                col = mix(col, mcol, 0.95);
                            if (d < max(lw * 1.6, 0.75))
                                col = vec3(1.0);
                        }
                    }
                }
            }
        }

        /* 4. Directional Sun / Moon compass in top-right corner */
        if (dir_intensity > 0.001) {
            vec2 comp_c = vec2(float(last.x) - 16.0, 16.0);
            vec2 dc = v_p - comp_c;
            float cd = length(dc);
            if (cd < 12.2) {
                float dmax = max(max(dir_col.r, dir_col.g), max(dir_col.b, 0.01));
                vec3 dcol = mix(dir_col / dmax, vec3(1.0), 0.25);
                if (cd < 11.2)
                    col = mix(col, vec3(0.05, 0.07, 0.12), 0.62);
                /* Outer compass circle */
                if (abs(cd - 10.6) < lw * 1.1)
                    col = mix(col, dcol, 0.85);
                /* Subtle cardinal ticks */
                if (cd > 8.6 && cd < 10.6 && (abs(dc.x) < lw * 0.9 || abs(dc.y) < lw * 0.9))
                    col = mix(col, vec3(0.65, 0.72, 0.85), 0.60);
                /* Ray from center toward dir_vec (sun/moon position) */
                float proj = dot(dc, dir_vec);
                float perp_d = abs(dc.x * (-dir_vec.y) + dc.y * dir_vec.x);
                if (proj >= 0.0 && proj <= 8.4 && perp_d < lw * 1.15)
                    col = mix(col, dcol, 0.95);
                /* Sun/moon glowing dot at tip of dir_vec */
                if (length(dc - dir_vec * 8.2) < 1.9)
                    col = mix(col, vec3(1.0), 0.95);
                /* Subtle opposite shadow-cast direction stub (-dir_vec) */
                if (proj < 0.0 && proj >= -5.2 && perp_d < lw * 0.9)
                    col = mix(col, vec3(0.30, 0.82, 0.96), 0.70);
                /* Center pivot dot */
                if (cd < 1.0)
                    col = vec3(1.0);
            }
        }
    }

    o = vec4(col, 1.0);
}
