/* light2d.c: optional 2D scene lighting, dynamic cast shadows, rim highlights, and atmospheric
 * overworld effects (cloud shadows, water shimmer) as a composable eng_scene_pass (scene_pass.h). */
#include <math.h>
#include <string.h>

#include "scene_pass.h"
#include "shaders/programs.h"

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
        light_off = eng_scene_data_words((size_t)L->light_count * 16);
        for (k = 0; k < L->light_count; k++) {
            const nshvc_point_light *pt = &L->lights[k];
            uint32_t b = light_off + k * 16;
            uint32_t shape = (pt->shape <= NSHVC_LIGHT_AREA) ? (uint32_t)pt->shape : 0u;
            float sc_raw = pt->shaft_contrast > 0.0f ? pt->shaft_contrast : 0.72f;
            if (sc_raw > 1.0f) sc_raw = 1.0f;
            uint32_t sc_q = (uint32_t)(sc_raw * 31.0f + 0.5f) & 0x1Fu;
            float sr_raw = pt->shaft_streaks > 0.5f ? pt->shaft_streaks : 4.0f;
            if (sr_raw < 2.0f) sr_raw = 2.0f;
            if (sr_raw > 12.0f) sr_raw = 12.0f;
            uint32_t sr_q = (uint32_t)(sr_raw + 0.5f) & 0x0Fu;
            uint32_t packed_flags = ((uint32_t)pt->flags & 0x0Fu) | (shape << 4)
                                  | (((uint32_t)pt->flags & 0x30u) << 2)
                                  | (pt->casts_shadows ? 0x100u : 0u)
                                  | (sc_q << 9) | (sr_q << 14);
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
            pack_f(f, b + 10, (float)packed_flags);
            pack_f(f, b + 11, pt->shimmer > 0.0f ? pt->shimmer : 1.0f);
            pack_f(f, b + 12, cosf(rad));
            pack_f(f, b + 13, sinf(rad));
            pack_f(f, b + 14, cosf(cone * 0.01745329252f));
            pack_f(f, b + 15, half_w);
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
               | (has_rift_lens ? 4 : 0) | (scene_tex == who_tex ? 8 : 0);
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
    u->i[7][2] = 0;
    u->i[7][3] = 0;
    d->tex[0] = scene_tex;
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
