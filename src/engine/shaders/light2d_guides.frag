#version 450
#extension GL_GOOGLE_include_directive : require
/* light2d_guides.frag: optional F10 dev-editor overlay for light2d (P_LIGHT2D_GUIDES).
 * Draws unlit UI rect frames, shadow caster boxes, light radius/cone/aperture gizmos,
 * 2D wall light blockers, and directional sun/moon compass using premultiplied RR_BLEND_OVER.
 * Kept separate from light2d.frag so normal gameplay pays zero register/bytecode cost. */
#include "common.glsl"
layout(location = 0) in vec2 v_t;
layout(location = 1) in vec2 v_p;
layout(location = 0) out vec4 o;

float wf(int idx)
{
    return uintBitsToFloat(data.w[idx]);
}

void guide_over(inout vec4 dst, vec3 rgb, float a)
{
    dst = vec4(rgb * a, a) + dst * (1.0 - a);
}

void main()
{
    ivec2 last = ivec2(u.i[0].xy) - ivec2(1);
    int rect_off = u.i[0].w;
    int rect_cnt = u.i[4].w;
    int light_off = u.i[2].y;
    int light_cnt = u.i[2].z;
    int shadow_off = u.i[2].w;
    int shadow_cnt = u.i[3].x;
    int blocker_off = u.i[7].x;
    int blocker_cnt = u.i[7].y;
    vec2 dir_vec = u.f[6].zw;
    vec3 dir_col = u.f[7].xyz;
    float dir_intensity = u.f[7].w;

    float px = clamp(max(fwidth(v_p.x), fwidth(v_p.y)), 0.12, 1.0);
    float lw = max(px * 1.15, 0.26);
    vec4 out_p = vec4(0.0);

    /* 1. Unlit UI mask rectangles (dashed magenta outline) */
    for (int ri = 0; ri < rect_cnt; ri++) {
        int rb = rect_off + ri * 4;
        float rx0 = wf(rb + 0), ry0 = wf(rb + 1);
        float rx1 = wf(rb + 2), ry1 = wf(rb + 3);
        if (v_p.x >= rx0 - lw && v_p.x <= rx1 + lw && v_p.y >= ry0 - lw && v_p.y <= ry1 + lw) {
            float d_edge = min(min(abs(v_p.x - rx0), abs(v_p.x - rx1)),
                               min(abs(v_p.y - ry0), abs(v_p.y - ry1)));
            if (d_edge < lw * 1.1 && fract((v_p.x + v_p.y) * 0.22) < 0.55)
                guide_over(out_p, vec3(1.0, 0.35, 0.85), 0.72);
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
            if (v_p.x >= x0 - lw && v_p.x <= x1 + lw && v_p.y >= y0 - lw && v_p.y <= y1 + lw) {
                float d_box = min(min(abs(v_p.x - x0), abs(v_p.x - x1)),
                                  min(abs(v_p.y - y0), abs(v_p.y - y1)));
                if (d_box < lw * 0.95 && fract((v_p.x + v_p.y) * 0.28) < 0.52)
                    guide_over(out_p, gcol, 0.45);
            }
            if (v_p.x >= x0 && v_p.x <= x1 && abs(v_p.y - y1) < lw * 1.1)
                guide_over(out_p, gcol, 0.78);
            vec2 df = abs(v_p - cpos);
            if ((df.x < 2.2 && df.y < lw * 1.15) || (df.y < 2.2 && df.x < lw * 1.15))
                guide_over(out_p, vec3(1.0), 0.90);
        }
    }

    /* 3. Local lights: POINT (rings+crosshair), SPOT (cone+arrow), AREA (window bar+beam+arrow) */
    for (int li = 0; li < light_cnt; li++) {
        int b = light_off + li * 24;
        vec2 lpos = vec2(wf(b + 0), wf(b + 1));
        float radius = max(wf(b + 2), 0.001);
        float inner = clamp(wf(b + 3), 0.0, radius * 0.99);
        vec3 lcol = vec3(wf(b + 4), wf(b + 5), wf(b + 6));
        uint lflags = word(b + 10);
        if ((lflags & (2u | 64u)) != 0u)
            continue;
        int lshape = int((lflags >> 4) & 3u);
        vec2 emit_dir = vec2(wf(b + 12), wf(b + 13));
        float cos_cone = clamp(wf(b + 14), 0.02, 0.996);
        float half_w = max(wf(b + 15), 0.0);

        vec2 dp = v_p - lpos;
        float d = length(dp);
        uint gobo_word = word(b + 23);
        int gobo_slot = int(gobo_word & 15u);
        float gobo_str = wf(b + 17);
        float gobo_off_x = (float((gobo_word >> 16) & 4095u) - 2047.0) * (128.0 / 2047.0);
        float gobo_w = max(wf(b + 22), 0.25);
        float max_reach = radius * max(1.0, gobo_w) + half_w + abs(gobo_off_x) + lw * 4.0;
        if (d > max_reach)
            continue;

        float lmax = max(max(lcol.r, lcol.g), max(lcol.b, 0.01));
        vec3 mcol = mix(lcol / lmax, vec3(1.0), 0.24);

        if (lshape == 0) {
            if (abs(d - radius) < lw * 1.05) {
                float segs = clamp(floor(radius * 0.42), 18.0, 48.0);
                float ang = atan(dp.y, dp.x) / 6.2831853 + 0.5;
                if (fract(ang * segs) < 0.50)
                    guide_over(out_p, mcol, 0.46);
            }
            if (inner > 1.5 && abs(d - inner) < lw * 0.95) {
                float ang = atan(dp.y, dp.x) / 6.2831853 + 0.5;
                if (fract(ang * 16.0) < 0.62)
                    guide_over(out_p, mcol, 0.62);
            }
            vec2 adp = abs(dp);
            if (adp.x <= 4.2 + lw && adp.y <= 4.2 + lw) {
                if ((adp.x < 4.2 + lw && adp.y < lw * 2.1) || (adp.y < 4.2 + lw && adp.x < lw * 2.1))
                    guide_over(out_p, vec3(0.0), 0.55);
                if (abs((adp.x + adp.y) - 2.4) < lw * 1.1)
                    guide_over(out_p, mcol, 0.88);
                if ((adp.x < 4.2 && adp.y < lw * 1.05) || (adp.y < 4.2 && adp.x < lw * 1.05))
                    guide_over(out_p, mcol, 0.95);
                if (d < max(lw * 1.6, 0.75))
                    guide_over(out_p, vec3(1.0), 1.0);
            }
        } else {
            vec2 tang = vec2(-emit_dir.y, emit_dir.x);
            float sin_cone = sqrt(max(1.0 - cos_cone * cos_cone, 0.0));
            vec2 ray_p = emit_dir * cos_cone + tang * sin_cone;
            vec2 ray_m = emit_dir * cos_cone - tang * sin_cone;
            float fwd = dot(dp, emit_dir);
            float lat = dot(dp, tang);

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
                guide_over(out_p, mcol, 0.58);
            }

            vec2 eff_g = (lshape == 2) ? (lpos + tang * clamp(lat, -half_w, half_w)) : lpos;
            if (abs(length(v_p - eff_g) - radius) < lw * 1.05 && fwd >= 0.0) {
                bool in_beam = (lshape == 1)
                             ? (d > 0.5 && dot(dp / d, emit_dir) >= cos_cone)
                             : (abs(lat) <= half_w + fwd * (sin_cone / max(cos_cone, 0.08)) + 1.0);
                if (in_beam) {
                    float segs = clamp(floor(radius * 0.40), 16.0, 44.0);
                    float ang = atan(dp.y, dp.x) / 6.2831853 + 0.5;
                    if (fract(ang * segs) < 0.50)
                        guide_over(out_p, mcol, 0.48);
                }
            }

            float alen = clamp(radius * 0.28, 10.0, 18.0);
            if (fwd >= 0.0 && fwd <= alen && abs(lat) < lw * 1.15)
                guide_over(out_p, mcol, 0.92);
            vec2 dt = v_p - (lpos + emit_dir * alen);
            float back = dot(dt, -emit_dir);
            float side = abs(dot(dt, tang));
            if (back >= 0.0 && back <= 4.2 && abs(side - back * 0.60) < lw * 1.15)
                guide_over(out_p, vec3(1.0), 0.92);

            if (lshape == 2) {
                if (abs(lat) <= half_w + lw * 1.5 && abs(fwd) < lw * 2.5)
                    guide_over(out_p, vec3(0.0), 0.52);
                if (abs(lat) <= half_w + lw && abs(fwd) < lw * 1.55)
                    guide_over(out_p, mcol, 0.96);
                if ((abs(abs(lat) - half_w) < 1.3 && abs(fwd) < 2.6) || d < max(lw * 1.7, 0.9))
                    guide_over(out_p, vec3(1.0), 1.0);
            } else {
                vec2 adp = abs(dp);
                if (adp.x <= 4.2 + lw && adp.y <= 4.2 + lw) {
                    if (abs((adp.x + adp.y) - 2.4) < lw * 1.1)
                        guide_over(out_p, mcol, 0.90);
                    if ((adp.x < 4.0 && adp.y < lw * 1.05) || (adp.y < 4.0 && adp.x < lw * 1.05))
                        guide_over(out_p, mcol, 0.95);
                    if (d < max(lw * 1.6, 0.75))
                        guide_over(out_p, vec3(1.0), 1.0);
                }
            }

            if (gobo_slot > 0 && gobo_str > 0.001) {
                float gs = wf(b + 20);
                float ge = wf(b + 21);
                float gobo_ang = (float((gobo_word >> 4) & 4095u) - 2047.0) * (90.0 / 2047.0);
                vec2 g_dir = emit_dir;
                vec2 g_tang = tang;
                if (abs(gobo_ang) >= 0.05) {
                    float ar = gobo_ang * 0.01745329252;
                    float ca = cos(ar);
                    float sa = sin(ar);
                    g_dir = emit_dir * ca + tang * sa;
                    g_tang = vec2(-g_dir.y, g_dir.x);
                }
                vec2 g_rel = dp - tang * gobo_off_x;
                float g_fwd = dot(g_rel, g_dir);
                float g_lat = dot(g_rel, g_tang);
                float s_dist = gs * radius;
                float e_dist = ge * radius;
                float tan_c = sin_cone / max(cos_cone, 0.08);
                float patch_hw = ((lshape == 2 ? half_w : 2.5) + max(g_fwd, 0.0) * tan_c * 0.92) * gobo_w;
                bool on_near = abs(g_fwd - s_dist) < lw * 1.1 && abs(g_lat) <= patch_hw + lw;
                bool on_far  = abs(g_fwd - e_dist) < lw * 1.1 && abs(g_lat) <= patch_hw + lw;
                bool on_side = g_fwd >= s_dist - lw && g_fwd <= e_dist + lw && abs(abs(g_lat) - patch_hw) < lw * 1.1;
                if ((on_near || on_far) && fract((g_lat + 256.0) * 0.28) < 0.62) {
                    guide_over(out_p, vec3(0.24, 0.96, 1.0), 0.86);
                } else if (on_side && fract((g_fwd + 256.0) * 0.28) < 0.62) {
                    guide_over(out_p, vec3(0.24, 0.96, 1.0), 0.86);
                }
            }
        }
    }

    /* 4. 2D wall light blockers (orange-red bars with white endpoint handles) */
    for (int bi = 0; bi < blocker_cnt; bi++) {
        int bb = blocker_off + bi * 8;
        if (wf(bb + 6) <= 0.0)
            continue;
        vec2 a = vec2(wf(bb + 0), wf(bb + 1));
        vec2 seg = vec2(wf(bb + 2), wf(bb + 3));
        float t = clamp(dot(v_p - a, seg) * wf(bb + 7), 0.0, 1.0);
        float d = length(v_p - (a + seg * t));
        float da = length(v_p - a);
        float db = length(v_p - (a + seg));

        if (d < lw * 3.0 || da < 3.4 || db < 3.4) {
            vec3 wall_col = mix(vec3(1.0, 0.56, 0.24), vec3(1.0, 0.28, 0.14), wf(bb + 4));
            if (d < lw * 2.5)
                guide_over(out_p, vec3(0.0), 0.55);
            if (d < lw * 1.45)
                guide_over(out_p, wall_col, 0.94);
            if (da < 2.6 || db < 2.6) {
                guide_over(out_p, wall_col, 0.92);
                if (da < 1.3 || db < 1.3)
                    guide_over(out_p, vec3(1.0), 1.0);
            }
        }
    }

    /* 5. Directional Sun / Moon compass in top-right corner */
    if (dir_intensity > 0.001) {
        vec2 comp_c = vec2(float(last.x) - 16.0, 16.0);
        vec2 dc = v_p - comp_c;
        float cd = length(dc);
        if (cd < 12.2) {
            float dmax = max(max(dir_col.r, dir_col.g), max(dir_col.b, 0.01));
            vec3 dcol = mix(dir_col / dmax, vec3(1.0), 0.25);
            if (cd < 11.2)
                guide_over(out_p, vec3(0.05, 0.07, 0.12), 0.62);
            if (abs(cd - 10.6) < lw * 1.1)
                guide_over(out_p, dcol, 0.85);
            if (cd > 8.6 && cd < 10.6 && (abs(dc.x) < lw * 0.9 || abs(dc.y) < lw * 0.9))
                guide_over(out_p, vec3(0.65, 0.72, 0.85), 0.60);
            float proj = dot(dc, dir_vec);
            float perp_d = abs(dc.x * (-dir_vec.y) + dc.y * dir_vec.x);
            if (proj >= 0.0 && proj <= 8.4 && perp_d < lw * 1.15)
                guide_over(out_p, dcol, 0.95);
            if (length(dc - dir_vec * 8.2) < 1.9)
                guide_over(out_p, vec3(1.0), 0.95);
            if (proj < 0.0 && proj >= -5.2 && perp_d < lw * 0.9)
                guide_over(out_p, vec3(0.30, 0.82, 0.96), 0.70);
            if (cd < 1.0)
                guide_over(out_p, vec3(1.0), 1.0);
        }
    }

    o = out_p;
}
