/* particles2d.c: optional blended 2D atmospheric particle and spark pass (eng_scene_pass).
 * Renders soft glowing motes, embers, fireflies, spores, dust, and velocity-elongated sparks
 * in-place on top of the lit/composed scene before any picture shader (e.g. Cathode CRT). */
#include <string.h>

#include "scene_pass.h"
#include "shaders/programs.h"

static void pack_f(rr_frame *f, uint32_t at, float v)
{
    memcpy(&f->data[at], &v, sizeof v);
}

static int particles2d_active(const eng_picture *p)
{
    return p->particles.count != 0 && p->particles.items != NULL;
}

static int particles2d_needs_who(const eng_picture *p)
{
    uint32_t k;
    for (k = 0; k < p->particles.count; k++) {
        uint8_t lm = p->particles.items[k].layer_mask;
        if (lm != 0 && (lm & NSHVC_LIGHT_ALL) != NSHVC_LIGHT_ALL)
            return 1;
    }
    return 0;
}

static void particles2d_emit(rr_frame *f, const eng_picture *p,
                             int32_t scene_tex, int32_t who_tex, int window_res)
{
    const nshvc_particles *P2 = &p->particles;
    rr_uniform *u;
    rr_cmd *d;
    uint32_t part_off = 0, rect_off = 0, k;

    (void)scene_tex;

    if (!P2->count || !P2->items)
        return;

    part_off = eng_scene_data_words((size_t)P2->count * 12);
    for (k = 0; k < P2->count; k++) {
        const nshvc_particle *pt = &P2->items[k];
        uint32_t b = part_off + k * 12;
        float sz = pt->size > 0.35f ? pt->size : 0.35f;
        if (sz > 16.0f) sz = 16.0f;
        float soft = (pt->shape == NSHVC_PARTICLE_PIXEL)
                   ? pt->softness
                   : (pt->softness > 0.0f ? pt->softness : 0.65f);
        uint32_t lmask = pt->layer_mask ? ((uint32_t)pt->layer_mask & NSHVC_LIGHT_ALL) : NSHVC_LIGHT_ALL;
        pack_f(f, b + 0, pt->x);
        pack_f(f, b + 1, pt->y);
        pack_f(f, b + 2, sz);
        pack_f(f, b + 3, pt->alpha);
        pack_f(f, b + 4, pt->r);
        pack_f(f, b + 5, pt->g);
        pack_f(f, b + 6, pt->b);
        pack_f(f, b + 7, pt->additivity);
        pack_f(f, b + 8, pt->vx);
        pack_f(f, b + 9, pt->vy);
        f->data[b + 10] = ((uint32_t)pt->shape & 0xFFu) | (lmask << 8);
        pack_f(f, b + 11, soft);
    }

    if (P2->clip_rect_count && P2->clip_rects) {
        rect_off = eng_scene_data_words((size_t)P2->clip_rect_count * 4);
        for (k = 0; k < P2->clip_rect_count; k++) {
            const nshvc_rect *r = &P2->clip_rects[k];
            uint32_t b = rect_off + k * 4;
            pack_f(f, b + 0, r->x0);
            pack_f(f, b + 1, r->y0);
            pack_f(f, b + 2, r->x1);
            pack_f(f, b + 3, r->y1);
        }
    }

    d = eng_scene_draw_instances(P_PARTICLES2D, P2->count, &u);
    d->blend = RR_BLEND_OVER;
    d->tex[10] = who_tex;
    u->f[5][3] = eng_scene_brightness();
    u->i[0][0] = (int32_t)part_off;
    u->i[0][1] = (int32_t)rect_off;
    u->i[0][2] = (int32_t)P2->clip_rect_count;
    u->i[0][3] = (int32_t)P2->style;
    u->i[1][0] = window_res;
    u->i[1][1] = who_tex != 0 ? 1 : 0;
    u->i[1][2] = 0;
    u->i[1][3] = 0;
}

const eng_scene_pass eng_particles2d = {
    .name = "particles2d",
    .active = particles2d_active,
    .needs_who = particles2d_needs_who,
    .in_place = 1,
    .emit = particles2d_emit
};
