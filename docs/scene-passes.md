# Composable Scene Passes and Optional 2D Lighting

`nativeshvc` provides an internal post-composition, pre-picture-shader pass hook (`src/engine/scene_pass.h`) so optional scene effects such as 2D dynamic lighting, atmospheric particles, or color grading can transform the composed SNES picture before final presentation or before a picture shader such as Cathode CRT.

Everything is strictly opt-in:

- When no scene passes are compiled in or active, `compose.c` takes its original fast path with zero extra render targets or copies.
- Active passes run **before** `eng_picture_shader`, so Cathode CRT (`src/engine/cathode.c`) needs zero changes and works identically with or without any scene pass.
- Multiple active passes chain automatically in registration order. A pass marked `in_place = 1` (such as `eng_particles2d`) blends directly onto the current render target in the same render pass without allocating an extra target or fullscreen copy.

---

## Pipeline Architecture

```
SNES layers + sprites + color math
        |
        v
  [ Raw Scene ]  (+ optional V_WHO layer-ID buffer if any pass requests it)
        |
        +---> 0 active passes: original direct path (no extra target)
        |
        +---> 1 active pass:   reads raw scene -> writes output target directly
        |
        +---> 2+ active passes: ping-pong via PASS_PING / PASS_PONG -> output target
        |
        v
  [ Picture Shader (optional, e.g. Cathode CRT) ] -> Window + Overlays
```

Both rendering paths in `compose.c` support scene passes transparently:

1. **Whole-dots path (`dots_picture()`):**
   - Without a picture shader: `DOTS_MAIN` (dot-resolution) and optional `DOTS_WHO` feed pass 0 directly into `RR_TARGET_WINDOW` at native window resolution (`window_res = 0`). If 2+ passes are active, intermediate passes chain at window resolution via `SCENE_PASS_PING` / `SCENE_PASS_PONG`.
   - With a picture shader (`dots_only`, e.g. Cathode CRT): raw scene renders to `DOTS_PASS_SRC`, active passes run at dot resolution (`P->w x P->h`, `RR_SPACE_TARGET`), and the final pass writes into `DOTS_MAIN` (with `show_rects()`). Cathode CRT then reads `eng_scene_picture(0)` (`DOTS_MAIN`) as usual, and static-frame caching (`!fresh` in `eng_scene_divert()`) automatically skips re-running the scene passes.
2. **Sub-dot / raster path (`compose_scene()` when `!whole_dots()`):**
   - Raw scene renders to `SCENE_PASS_SRC` (`samples = rr_samples()`), optional `V_WHO` to `SCENE_PASS_WHO` (`samples = 1`), intermediate passes ping-pong in `SCENE_PASS_PING` / `SCENE_PASS_PONG`, and the final pass writes `RR_TARGET_WINDOW`.
   - When Cathode CRT is active, `eng_scene_divert()` automatically resizes all `SCENE_PASS_*` targets to `raster_w x raster_h`, switches draws to `RR_SPACE_TARGET`, strips overlays onto `eng_scene_over()`, and duplicates passes cleanly across multi-stretch sub-dot rasters (`raster_times > 1`).

---

## Enabling Optional 2D Lighting (`NSHVC_LIGHT2D`)

`NSHVC_LIGHT2D` defaults to `OFF`. Pass `-DNSHVC_LIGHT2D=ON` at CMake configure time to compile `src/engine/light2d.c` and expose the lighting API in `include/nshvc/nshvc.h`:

```bash
cmake -S path/to/game -B build -DNSHVC_LIGHT2D=ON
```

### Public API (`#ifdef NSHVC_LIGHT2D`)

Call `nshvc_lighting_set(&lighting)` during your game's `draw()` callback (before `draw()` returns). Pass `NULL` or `.enabled = 0` to disable lighting for the current picture (for example on title screens, menus, or fade-outs).

```c
#ifdef NSHVC_LIGHT2D
nshvc_point_light lights[NSHVC_LIGHTS_MAX];
nshvc_shadow_caster shadows[NSHVC_SHADOWS_MAX];
nshvc_rect unlit_rects[NSHVC_UNLIT_RECTS_MAX];

nshvc_lighting L = {
    .enabled = 1,
    .style = NSHVC_LIGHT_SMOOTH,        /* or NSHVC_LIGHT_PIXEL (SNES dot grid) */
    .lit_layers = NSHVC_LIGHT_ALL,      /* BG1..BG4, Sprites, Backdrop bitmask */
    .shadow_layers = NSHVC_LIGHT_BG1 | NSHVC_LIGHT_BG2 | NSHVC_LIGHT_BACKDROP,
    .rim_layers = NSHVC_LIGHT_SPRITES,
    .ambient_r = 0.06f, .ambient_g = 0.17f, .ambient_b = 0.33f,
    .dir_x = -0.34f, .dir_y = -0.94f,
    .dir_r = 0.28f, .dir_g = 0.56f, .dir_b = 0.88f,
    .dir_intensity = 0.05f,
    .dir_casts_shadows = 1,
    .shadow_style = NSHVC_SHADOW_SPRITE, /* or NSHVC_SHADOW_OVAL */
    .shadow_length = 1.0f,
    .shadow_softness = 0.44f,
    .rim_strength = 0.68f,
    .body_shade = 0.70f,
    .contact_ao = 0.54f,
    .warmth_lift = 0.15f,
    .lights = lights, .light_count = nlights,
    .shadows = shadows, .shadow_count = nshadows,
    .unlit_rects = unlit_rects, .unlit_rect_count = nrects
};
nshvc_lighting_set(&L);
#endif
```

### Key Primitives

- **Light Shapes (`nshvc_point_light.shape`):**
  - `NSHVC_LIGHT_POINT` (0): omnidirectional radial falloff.
  - `NSHVC_LIGHT_SPOT` (1): directional cone controlled by `dir_angle` (degrees: `0` = right, `90` = down, `180` = left, `270` = up) and `cone_deg` (half-angle spread).
  - `NSHVC_LIGHT_AREA` (2): linear aperture segment of `width` dots emitting directionally along `dir_angle` (ideal for sunlit windows, doorways, and skylights).
- **Light Flags (`nshvc_point_light.flags`):**
  - `NSHVC_PLIGHT_CORE`: inner flame-core highlight (skips redundant rim math).
  - `NSHVC_PLIGHT_FLOOR_UP`: ground-level source that softly up-lights overhead sprites and architectural pillars.
  - `NSHVC_PLIGHT_SIGIL_GLOW`: emphasizes emissive floor pigments within the light's radius.
- **Shadow Casters (`nshvc_shadow_caster`):**
  - Coordinates are picture-dot foot anchors `(x, y)` with footprint `(radius_x, radius_y)`, `height`, `opacity`, and `kind` (`0` = actor, `1` = static prop/pillar/tree).
  - In `NSHVC_SHADOW_SPRITE` mode, actors project live sprite silhouettes sampled from `V_WHO`; static props fall back to smooth projected columns/ovals.
- **Unlit UI Regions (`nshvc_rect`):**
  - Dialogue boxes, HUD bands, and menus can be masked in picture-dot coordinates so text stays crisp and unlit regardless of scene darkness.
- **Overworld Atmosphere:**
  - `cloud_shadow` + `cloud_offset_x/y`: drifting soft cloud shadows across sunlit maps.
  - `water_shimmer` + `map_offset_x/y` + `time_sec`: subtle sunlit specular highlights on ocean tiles.
- **Limits:** `NSHVC_LIGHTS_MAX = 48`, `NSHVC_SHADOWS_MAX = 32`, `NSHVC_UNLIT_RECTS_MAX = 8`.

---

## Blended 2D Atmospheric Particles (`nshvc_particles_set`)

When `NSHVC_LIGHT2D=ON`, `nativeshvc` also compiles an `in_place = 1` instanced 2D particle pass (`src/engine/particles2d.c`, `eng_particles2d`) registered immediately after `eng_light2d`. Call `nshvc_particles_set(&particles)` during `draw()` (or pass `NULL` / `.count = 0` when inactive).

```c
#ifdef NSHVC_LIGHT2D
nshvc_particle pts[NSHVC_PARTICLES_MAX];
nshvc_particles P = {
    .enabled = 1,
    .style = NSHVC_LIGHT_SMOOTH,        /* or NSHVC_LIGHT_PIXEL (SNES dot grid) */
    .particles = pts, .count = npts,
    .clip_rects = unlit_rects, .clip_rect_count = nrects
};
nshvc_particles_set(&P);
#endif
```

- **Shapes (`nshvc_particle.shape`):**
  - `NSHVC_PARTICLE_SOFT` (0): radial soft-core glow mote (ideal for embers, fireflies, spores, and sunlit dust).
  - `NSHVC_PARTICLE_SPARK` (1): velocity-elongated streak oriented along `(vx, vy)` (ideal for magic sparks and crackle trails).
- **Blending (`nshvc_particle.additivity`):**
  - `0.0` = alpha-blended translucent mote, `1.0` = pure additive glow, and values in between interpolate smoothly using premultiplied `RR_BLEND_OVER` (`vec4(col * a, a * (1.0 - additivity))`) across all GPU backends without extra blend states.
- **Composability:**
  - Blends in-place onto `eng_light2d`'s output in the same render pass (zero extra targets or copies), works standalone if lighting is disabled, respects `clip_rects` so particles never bleed onto dialogue boxes or HUD windows, and runs cleanly before Cathode CRT.
- **Limits:** `NSHVC_PARTICLES_MAX = 256`, `NSHVC_UNLIT_RECTS_MAX = 8`.

---

## Contributing: Adding or Replacing a Scene Pass

The `eng_scene_pass` interface in `src/engine/scene_pass.h` is designed so new effects (such as 2D atmospheric particles, bloom, or an alternative lighting model) can be added or swapped in without modifying Cathode CRT or any GPU backend.

### 1. Define Your Pass

Create a new file (for example `src/engine/particles2d.c`) implementing `eng_scene_pass`:

```c
#include "scene_pass.h"
#include "shaders/programs.h"

static int particles2d_active(const eng_picture *p)
{
    return p->particles.count > 0;
}

static int particles2d_needs_who(const eng_picture *p)
{
    (void)p;
    return 1; /* return 0 if your pass does not read the V_WHO layer-ID texture */
}

static void particles2d_emit(rr_frame *f, const eng_picture *p,
                             int32_t scene_tex, int32_t who_tex, int window_res)
{
    rr_uniform *u;
    rr_cmd *d = eng_scene_draw(P_PARTICLES2D, &u);
    /* Reserve per-frame data words with eng_scene_data_words(count) if needed. */
    u->i[0][0] = p->w;
    u->i[0][1] = p->h;
    u->i[1][0] = window_res;
    d->tex[0] = scene_tex;
    d->tex[10] = who_tex;
}

const eng_scene_pass eng_particles2d = {
    .name = "particles2d",
    .active = particles2d_active,
    .needs_who = particles2d_needs_who,
    .emit = particles2d_emit
};
```

### 2. Register It in `scene_pass.h` and `compose.c`

Declare `extern const eng_scene_pass eng_particles2d;` in `src/engine/scene_pass.h` (behind your CMake compile definition) and add it to `scene_passes[]` in `src/engine/compose.c` in the exact order it should execute (for example, after `&eng_light2d`).

### 3. Gate It in `CMakeLists.txt`

Add an opt-in `option(NSHVC_... "..." OFF)` in `CMakeLists.txt` and conditionally attach your `.c` file and public compile definition to `nshvc`.

### 4. Add and Compile Shaders

1. Add your vertex/fragment GLSL shaders under `src/engine/shaders/`.
2. Append the program enum in `src/engine/shaders/programs.h`, bump `RR_PROGRAMS` in `src/render/rr.h`, and add the shader basename to `programs` in `src/render/shaders/build.sh`.
3. Run `./src/render/shaders/build.sh` with `glslangValidator`, `spirv-cross`, and `dxc` installed so all four generated shader tables (`rr_spv.h`, `rr_msl.h`, `rr_hlsl.h`, `rr_dxil.h`) are updated together.

Your pass will automatically compose with `eng_light2d` and with Cathode CRT across Vulkan, Metal, Direct3D 11, and Direct3D 12.
