/* light2d.c: optional 2D scene lighting, dynamic cast shadows, rim highlights, and atmospheric
 * overworld effects (cloud shadows, water shimmer) as a composable eng_scene_pass (scene_pass.h). */
#include <math.h>
#include <string.h>

#include "scene_pass.h"
#include "shaders/programs.h"

enum {
    SHAFT_BLUR_ROWS = 8,
    SHAFT_ATLAS_W   = NSHVC_SHAFT_PROFILE_WIDTH,
    SHAFT_ATLAS_H   = NSHVC_SHAFT_PROFILES_MAX * SHAFT_BLUR_ROWS,
    GOBO_TILE       = NSHVC_GOBO_SIZE,
    GOBO_GRID       = 4,
    GOBO_ATLAS_DIM  = GOBO_TILE * GOBO_GRID
};

static uint32_t shaft_atlas_tex;
static uint8_t  shaft_atlas_created;
static uint8_t  shaft_any_registered;
static uint32_t shaft_wrap_mask;
static uint8_t  shaft_slot_valid[NSHVC_SHAFT_PROFILES_MAX];
static uint8_t  shaft_slot_dirty[NSHVC_SHAFT_PROFILES_MAX];
static uint8_t  shaft_slot_bgra[NSHVC_SHAFT_PROFILES_MAX][SHAFT_BLUR_ROWS * SHAFT_ATLAS_W * 4];

static uint32_t gobo_atlas_tex;
static uint8_t  gobo_atlas_created;
static uint8_t  gobo_any_registered;
static uint8_t  gobo_slot_valid[NSHVC_GOBOS_MAX];
static uint8_t  gobo_slot_dirty[NSHVC_GOBOS_MAX];
static uint8_t  gobo_slot_bgra[NSHVC_GOBOS_MAX][GOBO_TILE * GOBO_TILE * 4];

static float clamp01f(float v)
{
    return v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
}

static uint8_t to_u8(float v)
{
    float c = clamp01f(v) * 255.0f + 0.5f;
    return (uint8_t)(c > 255.0f ? 255.0f : c);
}

void nshvc_lighting_shaft_profile_set(uint8_t slot, const uint32_t *rgba, uint32_t width, uint32_t flags)
{
    static const float sigmas[SHAFT_BLUR_ROWS] = {
        0.0f, 0.7f, 1.4f, 2.4f, 3.8f, 5.6f, 8.0f, 11.5f
    };
    float base[SHAFT_ATLAS_W][4];
    int wrap = (flags & NSHVC_SHAFT_PROFILE_WRAP) != 0u;
    uint32_t x, row;

    if (slot == 0 || slot >= NSHVC_SHAFT_PROFILES_MAX || !rgba || width == 0)
        return;

    /* Linearly resample input 0xAARRGGBB strip into SHAFT_ATLAS_W float samples. */
    for (x = 0; x < SHAFT_ATLAS_W; x++) {
        float src_x = ((float)x + 0.5f) * (float)width / (float)SHAFT_ATLAS_W - 0.5f;
        int i0, i1;
        float t;
        uint32_t p0, p1;
        float r0, g0, b0, a0, r1, g1, b1, a1, a, wa;

        if (width == 1) {
            i0 = i1 = 0;
            t = 0.0f;
        } else if (wrap) {
            float sx = fmodf(src_x, (float)width);
            if (sx < 0.0f) sx += (float)width;
            i0 = (int)floorf(sx);
            t = sx - (float)i0;
            i1 = (i0 + 1) % (int)width;
        } else {
            if (src_x < 0.0f) src_x = 0.0f;
            if (src_x > (float)(width - 1)) src_x = (float)(width - 1);
            i0 = (int)floorf(src_x);
            t = src_x - (float)i0;
            i1 = (i0 + 1 < (int)width) ? (i0 + 1) : i0;
        }
        p0 = rgba[i0];
        p1 = rgba[i1];
        a0 = (float)((p0 >> 24) & 0xFFu) / 255.0f;
        r0 = (float)((p0 >> 16) & 0xFFu) / 255.0f;
        g0 = (float)((p0 >>  8) & 0xFFu) / 255.0f;
        b0 = (float)( p0        & 0xFFu) / 255.0f;
        a1 = (float)((p1 >> 24) & 0xFFu) / 255.0f;
        r1 = (float)((p1 >> 16) & 0xFFu) / 255.0f;
        g1 = (float)((p1 >>  8) & 0xFFu) / 255.0f;
        b1 = (float)( p1        & 0xFFu) / 255.0f;

        a = a0 + (a1 - a0) * t;
        wa = a0 * (1.0f - t) + a1 * t;
        base[x][3] = a;
        if (wa > 1e-5f) {
            base[x][0] = (r0 * a0 * (1.0f - t) + r1 * a1 * t) / wa;
            base[x][1] = (g0 * a0 * (1.0f - t) + g1 * a1 * t) / wa;
            base[x][2] = (b0 * a0 * (1.0f - t) + b1 * a1 * t) / wa;
        } else {
            /* Keep opaque occluder RGB white so filtered neighbors never double-darken colored glass. */
            base[x][0] = 1.0f;
            base[x][1] = 1.0f;
            base[x][2] = 1.0f;
        }
    }

    /* Pre-convolve 8 Gaussian penumbra blur rows into BGRA byte buffer (0xAARRGGBB on LE). */
    for (row = 0; row < SHAFT_BLUR_ROWS; row++) {
        float sigma = sigmas[row];
        uint8_t *dst = &shaft_slot_bgra[slot][row * SHAFT_ATLAS_W * 4];
        if (sigma <= 0.0f) {
            for (x = 0; x < SHAFT_ATLAS_W; x++) {
                float a = base[x][3];
                float r = a < 0.001f ? 1.0f : base[x][0];
                float g = a < 0.001f ? 1.0f : base[x][1];
                float b = a < 0.001f ? 1.0f : base[x][2];
                dst[x * 4 + 0] = to_u8(b);
                dst[x * 4 + 1] = to_u8(g);
                dst[x * 4 + 2] = to_u8(r);
                dst[x * 4 + 3] = to_u8(a);
            }
            continue;
        }
        {
            int rad = (int)ceilf(sigma * 2.5f);
            float inv_2s2 = 1.0f / (2.0f * sigma * sigma);
            if (rad > 31) rad = 31;
            for (x = 0; x < SHAFT_ATLAS_W; x++) {
                float sum_w = 0.0f, sum_a = 0.0f, sum_wa = 0.0f;
                float sum_r = 0.0f, sum_g = 0.0f, sum_b = 0.0f;
                int k;
                for (k = -rad; k <= rad; k++) {
                    float w = expf(-(float)(k * k) * inv_2s2);
                    int idx = (int)x + k;
                    sum_w += w;
                    if (wrap) {
                        idx &= (SHAFT_ATLAS_W - 1);
                    } else if (idx < 0 || idx >= (int)SHAFT_ATLAS_W) {
                        /* Outside aperture: opaque dark wall (a=0), zero tint weight. */
                        continue;
                    }
                    {
                        float a = base[idx][3];
                        float wa = w * a;
                        sum_a += wa;
                        sum_wa += wa;
                        sum_r += wa * base[idx][0];
                        sum_g += wa * base[idx][1];
                        sum_b += wa * base[idx][2];
                    }
                }
                {
                    float a_out = sum_w > 0.0f ? (sum_a / sum_w) : 0.0f;
                    float r_out = sum_wa > 1e-5f ? (sum_r / sum_wa) : 1.0f;
                    float g_out = sum_wa > 1e-5f ? (sum_g / sum_wa) : 1.0f;
                    float b_out = sum_wa > 1e-5f ? (sum_b / sum_wa) : 1.0f;
                    dst[x * 4 + 0] = to_u8(b_out);
                    dst[x * 4 + 1] = to_u8(g_out);
                    dst[x * 4 + 2] = to_u8(r_out);
                    dst[x * 4 + 3] = to_u8(a_out);
                }
            }
        }
    }

    shaft_slot_valid[slot] = 1;
    shaft_slot_dirty[slot] = 1;
    shaft_any_registered = 1;
    if (wrap)
        shaft_wrap_mask |= (1u << slot);
    else
        shaft_wrap_mask &= ~(1u << slot);
}

void nshvc_lighting_gobo_set(uint8_t slot, const uint32_t *rgba, uint32_t width, uint32_t height, uint32_t flags)
{
    uint8_t *dst;
    uint32_t x, y;
    (void)flags;

    if (slot == 0 || slot >= NSHVC_GOBOS_MAX || !rgba || width == 0 || height == 0)
        return;

    dst = gobo_slot_bgra[slot];
    for (y = 0; y < GOBO_TILE; y++) {
        float sy = (height == 1) ? 0.0f : (((float)y + 0.5f) * (float)height / (float)GOBO_TILE - 0.5f);
        int y0, y1;
        float ty;
        if (sy < 0.0f) sy = 0.0f;
        if (sy > (float)(height - 1)) sy = (float)(height - 1);
        y0 = (int)floorf(sy);
        ty = sy - (float)y0;
        y1 = (y0 + 1 < (int)height) ? (y0 + 1) : y0;
        for (x = 0; x < GOBO_TILE; x++) {
            float sx = (width == 1) ? 0.0f : (((float)x + 0.5f) * (float)width / (float)GOBO_TILE - 0.5f);
            int x0, x1;
            float tx;
            uint32_t p00, p10, p01, p11;
            float w00, w10, w01, w11;
            float a00, a10, a01, a11, a_out, wa;
            float r_acc, g_acc, b_acc, r_out, g_out, b_out;
            uint32_t off = (y * GOBO_TILE + x) * 4;

            if (sx < 0.0f) sx = 0.0f;
            if (sx > (float)(width - 1)) sx = (float)(width - 1);
            x0 = (int)floorf(sx);
            tx = sx - (float)x0;
            x1 = (x0 + 1 < (int)width) ? (x0 + 1) : x0;

            p00 = rgba[(uint32_t)y0 * width + (uint32_t)x0];
            p10 = rgba[(uint32_t)y0 * width + (uint32_t)x1];
            p01 = rgba[(uint32_t)y1 * width + (uint32_t)x0];
            p11 = rgba[(uint32_t)y1 * width + (uint32_t)x1];

            a00 = (float)((p00 >> 24) & 0xFFu) / 255.0f;
            a10 = (float)((p10 >> 24) & 0xFFu) / 255.0f;
            a01 = (float)((p01 >> 24) & 0xFFu) / 255.0f;
            a11 = (float)((p11 >> 24) & 0xFFu) / 255.0f;

            w00 = (1.0f - tx) * (1.0f - ty);
            w10 = tx * (1.0f - ty);
            w01 = (1.0f - tx) * ty;
            w11 = tx * ty;

            a_out = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11;
            wa = a_out;
            if (wa > 1e-5f) {
                r_acc = w00 * a00 * (float)((p00 >> 16) & 0xFFu)
                      + w10 * a10 * (float)((p10 >> 16) & 0xFFu)
                      + w01 * a01 * (float)((p01 >> 16) & 0xFFu)
                      + w11 * a11 * (float)((p11 >> 16) & 0xFFu);
                g_acc = w00 * a00 * (float)((p00 >>  8) & 0xFFu)
                      + w10 * a10 * (float)((p10 >>  8) & 0xFFu)
                      + w01 * a01 * (float)((p01 >>  8) & 0xFFu)
                      + w11 * a11 * (float)((p11 >>  8) & 0xFFu);
                b_acc = w00 * a00 * (float)( p00        & 0xFFu)
                      + w10 * a10 * (float)( p10        & 0xFFu)
                      + w01 * a01 * (float)( p01        & 0xFFu)
                      + w11 * a11 * (float)( p11        & 0xFFu);
                r_out = (r_acc / wa) / 255.0f;
                g_out = (g_acc / wa) / 255.0f;
                b_out = (b_acc / wa) / 255.0f;
            } else {
                r_out = 1.0f;
                g_out = 1.0f;
                b_out = 1.0f;
            }
            dst[off + 0] = to_u8(b_out);
            dst[off + 1] = to_u8(g_out);
            dst[off + 2] = to_u8(r_out);
            dst[off + 3] = to_u8(a_out);
        }
    }

    gobo_slot_valid[slot] = 1;
    gobo_slot_dirty[slot] = 1;
    gobo_any_registered = 1;
}

static void pack_f(rr_frame *f, uint32_t at, float v)
{
    memcpy(&f->data[at], &v, sizeof v);
}

static int32_t pack_f_i32(float v)
{
    int32_t bits;
    memcpy(&bits, &v, sizeof bits);
    return bits;
}

static int light2d_active(const eng_picture *p)
{
    return p->lighting.enabled != 0;
}

static int light2d_needs_who(const eng_picture *p)
{
    (void)p;
    return 1;
}

static void light2d_emit(rr_frame *f, const eng_picture *p,
                         int32_t scene_tex, int32_t who_tex, int window_res)
{
    const nshvc_lighting *L = &p->lighting;
    rr_uniform *u;
    rr_cmd *d;
    uint32_t light_off = 0, shadow_off = 0, rect_off = 0, blocker_off = 0, k;
    int has_rift_lens = 0;

    if (L->light_count) {
        light_off = eng_scene_data_words((size_t)L->light_count * 24);
        for (k = 0; k < L->light_count; k++) {
            const nshvc_point_light *pt = &L->lights[k];
            uint32_t b = light_off + k * 24;
            uint32_t shape = (pt->shape <= NSHVC_LIGHT_AREA) ? (uint32_t)pt->shape : 0u;
            float sc_raw = pt->shaft_contrast > 0.0f ? pt->shaft_contrast : 0.72f;
            if (sc_raw > 1.0f) sc_raw = 1.0f;
            uint32_t sc_q = (uint32_t)(sc_raw * 31.0f + 0.5f) & 0x1Fu;
            float sr_raw = pt->shaft_streaks > 0.5f ? pt->shaft_streaks : 4.0f;
            if (sr_raw < 2.0f) sr_raw = 2.0f;
            if (sr_raw > 12.0f) sr_raw = 12.0f;
            uint32_t sr_q = (uint32_t)(sr_raw + 0.5f) & 0x0Fu;
            uint32_t prof_id = (pt->shaft_profile < NSHVC_SHAFT_PROFILES_MAX && shaft_slot_valid[pt->shaft_profile])
                             ? (uint32_t)pt->shaft_profile : 0u;
            uint32_t sec_id = (pt->shaft_secondary_profile < NSHVC_SHAFT_PROFILES_MAX && shaft_slot_valid[pt->shaft_secondary_profile])
                            ? (uint32_t)pt->shaft_secondary_profile : 0u;
            uint32_t motion = (pt->shaft_motion <= NSHVC_SHAFT_MOTION_SWELL) ? (uint32_t)pt->shaft_motion : 0u;
            uint32_t mirror = (pt->shaft_flags & NSHVC_SHAFT_MIRROR) ? 1u : 0u;
            uint32_t packed_flags = ((uint32_t)pt->flags & 0x0Fu) | (shape << 4)
                                  | (((uint32_t)pt->flags & 0x30u) << 2)
                                  | (pt->casts_shadows ? 0x100u : 0u)
                                  | (sc_q << 9) | (sr_q << 14)
                                  | (prof_id << 18) | (sec_id << 22)
                                  | (motion << 26) | (mirror << 28);
            if (pt->flags & NSHVC_PLIGHT_RIFT_LENS) {
                has_rift_lens = 1;
            }
            float rad = pt->dir_angle * 0.01745329252f;
            float cone = pt->cone_deg > 0.0f ? pt->cone_deg : (shape == NSHVC_LIGHT_AREA ? 70.0f : 45.0f);
            if (cone < 5.0f) cone = 5.0f;
            if (cone > 88.0f) cone = 88.0f;
            float half_w = (shape == NSHVC_LIGHT_AREA && pt->width > 0.0f) ? (pt->width * 0.5f) : 0.0f;
            float shaft = (shape != NSHVC_LIGHT_POINT && pt->shaft_strength > 0.0f)
                        ? (pt->shaft_strength > 1.0f ? 1.0f : pt->shaft_strength) : 0.0f;
            float blur = clamp01f(pt->shaft_blur);
            float gobo = (shape != NSHVC_LIGHT_POINT) ? clamp01f(pt->shaft_gobo) : 0.0f;
            float uv_scale = pt->shaft_uv_scale > 0.01f ? pt->shaft_uv_scale : 1.0f;
            if (uv_scale < 0.1f) uv_scale = 0.1f;
            if (uv_scale > 8.0f) uv_scale = 8.0f;
            pack_f(f, b + 0, pt->x);
            pack_f(f, b + 1, pt->y);
            pack_f(f, b + 2, pt->radius);
            pack_f(f, b + 3, pt->inner_radius);
            pack_f(f, b + 4, pt->r);
            pack_f(f, b + 5, pt->g);
            pack_f(f, b + 6, pt->b);
            pack_f(f, b + 7, pt->intensity);
            pack_f(f, b + 8, pt->falloff > 0.0f ? pt->falloff : 2.0f);
            pack_f(f, b + 9, shaft);
            f->data[b + 10] = packed_flags;
            pack_f(f, b + 11, pt->shimmer > 0.0f ? pt->shimmer : 1.0f);
            pack_f(f, b + 12, cosf(rad));
            pack_f(f, b + 13, sinf(rad));
            pack_f(f, b + 14, cosf(cone * 0.01745329252f));
            pack_f(f, b + 15, half_w);
            pack_f(f, b + 16, blur);
            pack_f(f, b + 17, gobo);
            pack_f(f, b + 18, uv_scale);
            pack_f(f, b + 19, pt->shaft_uv_offset);
            {
                float gs = clamp01f(pt->gobo_start);
                float ge = clamp01f(pt->gobo_end);
                float gw = pt->gobo_width > 0.05f ? pt->gobo_width : 1.0f;
                float ga = pt->gobo_angle;
                float gox = pt->gobo_offset_x;
                uint32_t gslot = (pt->gobo_profile < NSHVC_GOBOS_MAX && gobo_slot_valid[pt->gobo_profile])
                               ? (uint32_t)pt->gobo_profile : 0u;
                uint32_t ang_q, off_q;
                if (gs > 0.98f) gs = 0.98f;
                if (ge <= gs + 0.02f) ge = 1.0f;
                if (gw < 0.25f) gw = 0.25f;
                if (gw > 4.0f) gw = 4.0f;
                if (ga < -90.0f) ga = -90.0f;
                if (ga >  90.0f) ga =  90.0f;
                if (gox < -128.0f) gox = -128.0f;
                if (gox >  128.0f) gox =  128.0f;
                ang_q = (uint32_t)((ga + 90.0f) * (4094.0f / 180.0f) + 0.5f);
                off_q = (uint32_t)((gox + 128.0f) * (4094.0f / 256.0f) + 0.5f);
                if (ang_q > 4094u) ang_q = 4094u;
                if (off_q > 4094u) off_q = 4094u;
                pack_f(f, b + 20, gs);
                pack_f(f, b + 21, ge);
                pack_f(f, b + 22, gw);
                f->data[b + 23] = gslot | (ang_q << 4) | (off_q << 16);
            }
        }
    }
    if (L->shadow_count) {
        shadow_off = eng_scene_data_words((size_t)L->shadow_count * 8);
        for (k = 0; k < L->shadow_count; k++) {
            const nshvc_shadow_caster *s = &L->shadows[k];
            uint32_t b = shadow_off + k * 8;
            pack_f(f, b + 0, s->x);
            pack_f(f, b + 1, s->y);
            pack_f(f, b + 2, s->radius_x);
            pack_f(f, b + 3, s->radius_y);
            pack_f(f, b + 4, s->height);
            pack_f(f, b + 5, s->opacity);
            pack_f(f, b + 6, (float)s->kind);
            pack_f(f, b + 7, 0.0f);
        }
    }
    if (L->unlit_rect_count) {
        rect_off = eng_scene_data_words((size_t)L->unlit_rect_count * 4);
        for (k = 0; k < L->unlit_rect_count; k++) {
            const nshvc_rect *r = &L->unlit_rects[k];
            uint32_t b = rect_off + k * 4;
            pack_f(f, b + 0, r->x0);
            pack_f(f, b + 1, r->y0);
            pack_f(f, b + 2, r->x1);
            pack_f(f, b + 3, r->y1);
        }
    }
    if (L->blocker_count) {
        blocker_off = eng_scene_data_words((size_t)L->blocker_count * 8);
        for (k = 0; k < L->blocker_count; k++) {
            const nshvc_light_blocker *bl = &L->blockers[k];
            uint32_t b = blocker_off + k * 8;
            float dx = bl->x1 - bl->x0;
            float dy = bl->y1 - bl->y0;
            float len2 = dx * dx + dy * dy;
            float len = len2 > 0.25f ? sqrtf(len2) : 0.0f;
            float inv_len2 = len > 0.0f ? (1.0f / len2) : 0.0f;
            float op = bl->opacity > 0.0f ? (bl->opacity > 1.0f ? 1.0f : bl->opacity) : 1.0f;
            float soft = bl->softness > 0.0f ? bl->softness : 6.0f;
            pack_f(f, b + 0, bl->x0);
            pack_f(f, b + 1, bl->y0);
            pack_f(f, b + 2, dx);
            pack_f(f, b + 3, dy);
            pack_f(f, b + 4, op);
            pack_f(f, b + 5, soft);
            pack_f(f, b + 6, len);
            pack_f(f, b + 7, inv_len2);
        }
    }

    d = eng_scene_draw(P_LIGHT2D, &u);
    u->f[4][2] = L->dir_shadow_scale > 0.0f ? L->dir_shadow_scale : 1.0f;
    u->f[4][3] = L->shadow_length > 0.0f ? L->shadow_length : 1.0f;
    u->f[5][0] = L->ambient_r;
    u->f[5][1] = L->ambient_g;
    u->f[5][2] = L->ambient_b;
    u->f[5][3] = eng_scene_brightness();
    u->f[6][0] = L->rim_strength;
    u->f[6][1] = L->warmth_lift;
    {
        float dx = L->dir_x, dy = L->dir_y;
        float dl = sqrtf(dx * dx + dy * dy);
        if (dl > 0.0001f) {
            dx /= dl;
            dy /= dl;
        } else {
            dx = 0.0f;
            dy = -1.0f;
        }
        u->f[6][2] = dx;
        u->f[6][3] = dy;
    }
    u->f[7][0] = L->dir_r;
    u->f[7][1] = L->dir_g;
    u->f[7][2] = L->dir_b;
    u->f[7][3] = L->dir_intensity;
    u->i[0][0] = p->w;
    u->i[0][1] = p->h;
    u->i[0][2] = (int32_t)L->shadow_style;
    u->i[0][3] = (int32_t)rect_off;
    u->i[1][0] = window_res;
    u->i[1][1] = (int32_t)L->style;
    u->i[1][2] = (int32_t)(L->lit_layers ? L->lit_layers : NSHVC_LIGHT_ALL);
    u->i[1][3] = (int32_t)L->shadow_layers;
    u->i[2][0] = (int32_t)L->rim_layers;
    u->i[2][1] = (int32_t)light_off;
    u->i[2][2] = (int32_t)L->light_count;
    u->i[2][3] = (int32_t)shadow_off;
    u->i[3][0] = (int32_t)L->shadow_count;
    {
        int32_t sx = (int32_t)L->shake_x;
        int32_t sy = (int32_t)L->shake_y;
        if (sx < -6) sx = -6; else if (sx > 6) sx = 6;
        if (sy < -6) sy = -6; else if (sy > 6) sy = 6;
        u->i[3][1] = sx;
        u->i[3][2] = sy;
    }
    u->i[3][3] = (L->dir_casts_shadows ? 1 : 0) | (L->debug_guides ? 2 : 0)
               | (has_rift_lens ? 4 : 0) | (scene_tex == who_tex ? 8 : 0)
               | (L->mask_void ? 16 : 0);
    u->i[4][0] = (int32_t)((L->shadow_softness > 0.0f ? L->shadow_softness : 0.45f) * 1000.0f + 0.5f);
    u->i[4][1] = (int32_t)((L->body_shade >= 0.0f ? L->body_shade : 0.50f) * 1000.0f + 0.5f);
    u->i[4][2] = (int32_t)((L->contact_ao >= 0.0f ? L->contact_ao : 0.55f) * 1000.0f + 0.5f);
    u->i[4][3] = (int32_t)L->unlit_rect_count;
    u->i[5][0] = pack_f_i32(L->cloud_shadow > 0.0f ? L->cloud_shadow : 0.0f);
    u->i[5][1] = pack_f_i32(L->cloud_offset_x);
    u->i[5][2] = pack_f_i32(L->cloud_offset_y);
    u->i[5][3] = pack_f_i32(L->water_shimmer > 0.0f ? L->water_shimmer : 0.0f);
    u->i[6][0] = pack_f_i32(L->map_offset_x);
    u->i[6][1] = pack_f_i32(L->map_offset_y);
    u->i[6][2] = pack_f_i32(L->time_sec);
    u->i[6][3] = pack_f_i32(L->canopy_dapple > 0.0f ? (L->canopy_dapple > 1.0f ? 1.0f : L->canopy_dapple) : 0.0f);
    u->i[7][0] = (int32_t)blocker_off;
    u->i[7][1] = (int32_t)L->blocker_count;
    u->i[7][2] = (int32_t)shaft_wrap_mask;
    u->i[7][3] = 0;
    d->tex[0] = scene_tex;
    if (shaft_any_registered) {
        if (!shaft_atlas_created) {
            shaft_atlas_tex = eng_texture_id();
            eng_texture_create(f, shaft_atlas_tex, SHAFT_ATLAS_W, SHAFT_ATLAS_H, RR_BGRA8, 0);
            shaft_atlas_created = 1;
            for (k = 1; k < NSHVC_SHAFT_PROFILES_MAX; k++) {
                if (shaft_slot_valid[k])
                    shaft_slot_dirty[k] = 1;
            }
        }
        for (k = 1; k < NSHVC_SHAFT_PROFILES_MAX; k++) {
            if (shaft_slot_valid[k] && shaft_slot_dirty[k]) {
                uint8_t *out = eng_texture_write(f, shaft_atlas_tex, 0, k * SHAFT_BLUR_ROWS,
                                                 SHAFT_ATLAS_W, SHAFT_BLUR_ROWS, 4);
                memcpy(out, shaft_slot_bgra[k], sizeof shaft_slot_bgra[k]);
                shaft_slot_dirty[k] = 0;
            }
        }
        d->tex[1] = (int32_t)shaft_atlas_tex;
    }
    if (gobo_any_registered) {
        if (!gobo_atlas_created) {
            gobo_atlas_tex = eng_texture_id();
            eng_texture_create(f, gobo_atlas_tex, GOBO_ATLAS_DIM, GOBO_ATLAS_DIM, RR_BGRA8, 0);
            gobo_atlas_created = 1;
            for (k = 1; k < NSHVC_GOBOS_MAX; k++) {
                if (gobo_slot_valid[k])
                    gobo_slot_dirty[k] = 1;
            }
        }
        for (k = 1; k < NSHVC_GOBOS_MAX; k++) {
            if (gobo_slot_valid[k] && gobo_slot_dirty[k]) {
                uint32_t tx = (k & 3u) * GOBO_TILE;
                uint32_t ty = (k >> 2) * GOBO_TILE;
                uint8_t *out = eng_texture_write(f, gobo_atlas_tex, tx, ty,
                                                 GOBO_TILE, GOBO_TILE, 4);
                memcpy(out, gobo_slot_bgra[k], sizeof gobo_slot_bgra[k]);
                gobo_slot_dirty[k] = 0;
            }
        }
        d->tex[2] = (int32_t)gobo_atlas_tex;
    }
    d->tex[10] = who_tex;

    if (L->debug_guides) {
        rr_uniform u_copy = *u;
        rr_uniform *ug;
        rr_cmd *dg = eng_scene_draw(P_LIGHT2D_GUIDES, &ug);
        *ug = u_copy;
        dg->blend = RR_BLEND_OVER;
    }
}

const eng_scene_pass eng_light2d = {
    .name = "light2d",
    .active = light2d_active,
    .needs_who = light2d_needs_who,
    .emit = light2d_emit
};
