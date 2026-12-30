#version 450
#extension GL_GOOGLE_include_directive : require
/* particles2d.vert: instanced 2D blended particle quads in picture dot coordinates.
 * Uniforms:
 *   f[1].xy : picture width, height in dots
 *   f[5].w  : screen_bright (0..1)
 *   i[0].x  : part_off (word index in data.w, 12 floats per particle)
 *   i[0].y  : rect_off (word index of clip rects, 4 floats per rect)
 *   i[0].z  : rect_cnt
 *   i[0].w  : style (0 = smooth native-res, 1 = pixel-locked SNES dot grid) */
#include "common.glsl"

layout(location = 0) out vec2 v_uv;
layout(location = 1) out vec2 v_p;
layout(location = 2) out vec4 v_col;
layout(location = 3) out vec4 v_meta;
layout(location = 4) out vec4 v_geom;
layout(location = 5) out vec2 v_axis;

float wf(int idx) { return uintBitsToFloat(data.w[idx]); }

void main()
{
    int b = u.i[0].x + gl_InstanceIndex * 12;
    vec2 center = vec2(wf(b + 0), wf(b + 1));
    float size = max(wf(b + 2), 0.35);
    float alpha = clamp(wf(b + 3), 0.0, 1.0) * u.f[5].w;
    vec3 col = vec3(wf(b + 4), wf(b + 5), wf(b + 6));
    float add = clamp(wf(b + 7), 0.0, 1.0);
    vec2 vel = vec2(wf(b + 8), wf(b + 9));
    float shape = wf(b + 10);
    float soft = clamp(wf(b + 11), 0.05, 1.0);

    if (alpha <= 0.001) {
        gl_Position = NOWHERE;
        v_uv = vec2(0.0);
        v_p = vec2(0.0);
        v_col = vec4(0.0);
        v_meta = vec4(0.0);
        v_geom = vec4(0.0);
        v_axis = vec2(1.0, 0.0);
        return;
    }

    vec2 q = corner(gl_VertexIndex) * 2.0 - 1.0;
    vec2 ax = vec2(1.0, 0.0);
    vec2 ay = vec2(0.0, 1.0);
    float rx = size;
    float ry = size;

    if (shape > 0.5) {
        float sp = length(vel);
        if (sp > 0.01) {
            ax = vel / sp;
            ay = vec2(-ax.y, ax.x);
            rx = size * clamp(1.35 + sp * 0.025, 1.35, 3.80);
            ry = max(size * 0.58, 0.45);
        }
    }

    float pad = (u.i[0].w != 0) ? 1.0 : 0.0;
    float ex = rx + pad;
    float ey = ry + pad;
    vec2 p = center + ax * (q.x * ex) + ay * (q.y * ey);

    v_uv = q * vec2(ex / rx, ey / ry);
    v_p = p;
    v_col = vec4(col, alpha);
    v_meta = vec4(add, shape, soft, size);
    v_geom = vec4(center, rx, ry);
    v_axis = ax;
    gl_Position = clip_at(p, 0.0);
}
