#version 450
#extension GL_GOOGLE_include_directive : require
/* light2d.vert: full-picture quad in picture dot coordinates (0..P->w, 0..P->h). */
#include "common.glsl"
layout(location = 0) out vec2 v_t;
layout(location = 1) out vec2 v_p;
void main()
{
    vec4 r = u.f[2];
    vec2 p = mix(r.xy, r.zw, corner(gl_VertexIndex));
    v_t = p * u.f[4].xy;
    v_p = p;
    gl_Position = clip_at(p, u.f[3].y);
}
