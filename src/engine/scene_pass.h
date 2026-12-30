/* scene_pass.h: optional post-composition, pre-picture-shader passes (such as 2D lighting or
 * atmospheric particles) that transform the composed scene before presentation or a picture shader
 * (e.g. Cathode CRT). Composable: multiple active passes chain automatically in registration order.
 *
 * To add one:
 *   its pass      in a file here (and in CMakeLists.txt), as an eng_scene_pass
 *   its slot      in compose.c's scene_passes[] table
 * Picture shaders (such as Cathode CRT) and the renderers need no change. */
#ifndef ENG_SCENE_PASS_H
#define ENG_SCENE_PASS_H

#include "picture.h"

typedef struct eng_scene_pass {
    const char *name;
    int  (*active)(const eng_picture *p);       /* non-zero: run this pass for this picture */
    int  (*needs_who)(const eng_picture *p);    /* non-zero: provide V_WHO layer-ID texture */
    int  in_place;                              /* non-zero: blends onto current target without ping-pong copy */
    void (*emit)(rr_frame *f, const eng_picture *p,
                 int32_t scene_tex, int32_t who_tex, int window_res);
} eng_scene_pass;

#ifdef NSHVC_LIGHT2D
extern const eng_scene_pass eng_light2d;
extern const eng_scene_pass eng_particles2d;
#endif

/* compose.c helpers available inside eng_scene_pass.emit() */
uint32_t eng_scene_data_words(size_t count);    /* reserve `count` 32-bit words in F->data */
rr_cmd  *eng_scene_draw(int program, rr_uniform **u);   /* fullscreen quad over (0..P->w, 0..P->h) */
rr_cmd  *eng_scene_draw_instances(int program, uint32_t instances, rr_uniform **u); /* instanced quads */
float    eng_scene_brightness(void);            /* peak non-blank SNES master brightness (0..1) */

#endif
