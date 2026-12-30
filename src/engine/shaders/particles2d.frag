#version 450
#extension GL_GOOGLE_include_directive : require
/* particles2d.frag: blended soft glowing motes and velocity-elongated sparks.
 * Uses premultiplied RR_BLEND_OVER:
 *   additivity == 0.0 -> alpha blend (dust, spores)
 *   additivity == 1.0 -> pure additive glow (embers, fireflies, sparks) */
#include "common.glsl"

layout(location = 0) in vec2 v_uv;
layout(location = 1) in vec2 v_p;
layout(location = 2) in vec4 v_col;
layout(location = 3) in vec4 v_meta;
layout(location = 4) in vec4 v_geom;
layout(location = 5) in vec2 v_axis;
layout(location = 0) out vec4 o;

float wf(int idx) { return uintBitsToFloat(data.w[idx]); }

void main()
{
    int rect_off = u.i[0].y;
    int rect_cnt = u.i[0].z;
    for (int ri = 0; ri < rect_cnt; ri++) {
        int rb = rect_off + ri * 4;
        if (v_p.x >= wf(rb + 0) && v_p.x < wf(rb + 2) &&
            v_p.y >= wf(rb + 1) && v_p.y < wf(rb + 3))
            discard;
    }

    uint lmask = uint(floor(v_meta.w + 0.5));
    if (u.i[1].y != 0 && lmask != 0x3Fu) {
        ivec2 sz = textureSize(taux, 0);
        ivec2 tp = (u.i[1].x != 0)
                 ? clamp(ivec2(gl_FragCoord.xy), ivec2(0), sz - 1)
                 : clamp(ivec2(floor(v_p)), ivec2(0), sz - 1);
        float wa = texelFetch(taux, tp, 0).a;
        int wid = int(floor(wa * 8.0 + 0.5)) - 1;
        uint wbit = (wid >= 0 && wid < 6) ? (1u << uint(wid)) : 0u;
        if ((wbit & lmask) == 0u)
            discard;
    }

    int style = u.i[0].w;
    float add = v_meta.x;
    float shape = v_meta.y;
    float soft = v_meta.z;

    vec3 col = v_col.rgb;
    float mask = 0.0;

    if (shape > 1.5) {
        if (soft < 0.0 && (((int(floor(v_p.x)) + int(floor(v_p.y))) & 1) != 0))
            discard;
        mask = 1.0;
    } else {
        vec2 uv = v_uv;
        if (style != 0) {
            vec2 qp = floor(v_p) + 0.5;
            vec2 sc = floor(v_geom.xy) + 0.5;
            vec2 rel = qp - sc;
            vec2 ay = vec2(-v_axis.y, v_axis.x);
            uv = vec2(dot(rel, v_axis) / max(v_geom.z, 0.65),
                      dot(rel, ay)     / max(v_geom.w, 0.65));
        }

        if (shape > 0.5) {
            if (abs(uv.x) >= 1.0 || abs(uv.y) >= 1.0)
                discard;
            if (style != 0) {
                float d = max(abs(uv.x), abs(uv.y));
                mask = (d < 0.5) ? 1.0 : (1.0 - smoothstep(0.5, 1.0, d)) * 0.65;
                col = mix(col, vec3(1.0), (d < 0.45 ? 0.45 : 0.0) * (0.35 + 0.65 * add));
            } else {
                float taper = 1.0 - smoothstep(0.0, 1.0, abs(uv.x));
                float across = exp(-uv.y * uv.y * 5.0);
                float core = exp(-(uv.x * uv.x * 2.5 + uv.y * uv.y * 11.0));
                mask = clamp(taper * across * 0.90 + core * 0.65, 0.0, 1.0);
                col = mix(col, vec3(1.0), core * 0.60 * (0.35 + 0.65 * add));
            }
        } else {
            float d = length(uv);
            if (d >= 1.0)
                discard;
            if (style != 0) {
                mask = (d < 0.45) ? 1.0 : (1.0 - smoothstep(0.45, 1.0, d)) * 0.62;
                col = mix(col, vec3(1.0), (d < 0.40 ? 0.35 : 0.0) * add);
            } else {
                float core = exp(-d * d * mix(5.8, 2.8, soft));
                float halo = (1.0 - smoothstep(0.10, 1.0, d)) * 0.52 * soft;
                mask = clamp(core + halo, 0.0, 1.0);
                col = mix(col, vec3(1.0), core * 0.38 * add);
            }
        }
    }

    float a = clamp(mask * v_col.a, 0.0, 1.0);
    if (a <= 0.001)
        discard;
    o = vec4(col * a, a * (1.0 - add));
}
