/* light2d_blockers.glsl: analytic 2D line-segment wall occluders with physically
 * widening soft penumbra and dev debug guide rendering for light2d.frag.
 *
 * Each blocker occupies 8 floats in data.w starting at blocker_off (CPU-precomputed):
 *   b + 0, b + 1 : segment start (x0, y0) in picture dots
 *   b + 2, b + 3 : segment delta (dx, dy) = (x1 - x0, y1 - y0)
 *   b + 4        : opacity (0..1)
 *   b + 5        : penumbra softness in picture dots
 *   b + 6        : segment length (0 if degenerate)
 *   b + 7        : 1.0 / (segment length^2)
 */

float eval_blockers_vis(vec2 pos, vec2 lpos, int lshape, vec2 tang, float half_w,
                        int blocker_off, int blocker_cnt)
{
    float vis = 1.0;
    vec2 lp = pos - lpos;
    float len_lp = max(length(lp), 0.001);
    float proj_hw = (lshape == 2) ? (half_w * abs(tang.y * lp.x - tang.x * lp.y) / len_lp * 0.60) : 0.0;

    for (int bi = 0; bi < blocker_cnt; bi++) {
        int bb = blocker_off + bi * 8;
        float seg_len = wf(bb + 6);
        if (seg_len <= 0.0)
            continue;
        float op = wf(bb + 4);
        vec2 a = vec2(wf(bb + 0), wf(bb + 1));
        vec2 seg = vec2(wf(bb + 2), wf(bb + 3));

        /* Only occlude when the light and pixel lie on opposite sides of the wall line. */
        float side_l = (lpos.x - a.x) * seg.y - (lpos.y - a.y) * seg.x;
        float side_p = (pos.x - a.x) * seg.y - (pos.y - a.y) * seg.x;
        if (side_l * side_p >= 0.0 || abs(side_l) < 0.001)
            continue;

        float denom = side_l - side_p;
        float u_hit = side_l / denom;
        float v_seg = dot(lpos + lp * u_hit - a, seg) * wf(bb + 7);

        /* Positive inside segment, negative past either wall endpoint. */
        float d_inside = min(v_seg, 1.0 - v_seg) * seg_len;
        float d_perp = (d_inside / max(u_hit, 0.05)) * clamp(abs(denom) / (seg_len * len_lp), 0.05, 1.0);

        float soft = wf(bb + 5);
        float dist_past = (1.0 - u_hit) * len_lp;
        float pen = max(soft * 0.35 + (dist_past / max(u_hit * len_lp, 6.0)) * (soft * 0.45 + proj_hw), 0.75);

        vis *= (1.0 - smoothstep(-pen, pen, d_perp) * smoothstep(0.0, 1.5, dist_past) * op);
        if (vis <= 0.001)
            break;
    }
    return vis;
}
