/* scene_layers.glsl: decode dual-screen layer IDs carried in the alpha channel
 * of a composed scene texture (compose.c noting / noting_sub, maths.glsl).
 *
 * Encoding (8-bit unorm alpha byte):
 *   base = (main_id * 255 + 4) >> 3      for main_id in 1..6 (BG1..BG4, SPRITES, BACKDROP)
 *   tag  = base + sub_id                 for sub_id in 0..5 (0 = none, 1..5 = BG1..BG4, SPRITES)
 *
 * Because sub_id is at most 5, int(alpha * 8.0 + 0.5) still recovers main_id
 * exactly for external picture shaders and show_peel.frag. */

uint nshvc_main_layer_bit(float wa)
{
    uint id = uint(wa * 8.0 + 0.5);
    return (id >= 1u && id <= 6u) ? (1u << (id - 1u)) : 0u;
}

uint nshvc_sub_layer_bit(float wa)
{
    uint main_id = uint(wa * 8.0 + 0.5);
    if (main_id < 1u || main_id > 6u)
        return 0u;
    uint base = (main_id * 255u + 4u) >> 3u;
    uint tag = uint(wa * 255.0 + 0.5);
    uint sub_id = (tag > base) ? (tag - base) : 0u;
    return (sub_id >= 1u && sub_id <= 5u) ? (1u << (sub_id - 1u)) : 0u;
}

/* Visible opaque surface layer: prefers the main screen layer, except when
 * main is BACKDROP (bit 5 = 32) and colour maths blended a real sub-screen layer. */
uint nshvc_surface_layer_bit(float wa)
{
    uint m = nshvc_main_layer_bit(wa);
    uint s = nshvc_sub_layer_bit(wa);
    return (m == 32u && s != 0u) ? s : m;
}

/* Union of surface layer and any blended sub-screen layer visible at the pixel. */
uint nshvc_visible_layer_bits(float wa)
{
    uint m = nshvc_main_layer_bit(wa);
    uint s = nshvc_sub_layer_bit(wa);
    return ((m == 32u && s != 0u) ? s : m) | s;
}
