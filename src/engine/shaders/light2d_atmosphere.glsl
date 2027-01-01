/* light2d_atmosphere.glsl: volumetric light shafts (god rays) and world-space
 * dappled forest canopy lighting (komorebi) for light2d.frag.
 *
 * Pure analytic helpers (zero texture fetches, mobile GPU 60 FPS safe).
 */

/* Volumetric light shaft contribution along a SPOT (1) or AREA (2) beam.
 * Returns a scalar intensity factor to multiply by (lcol * intensity * blk_vis). */
float eval_volumetric_shaft(vec2 pos, vec2 lpos, vec2 emit_dir, vec2 tang,
                            int lshape, float half_w, float cos_cone, float radius,
                            float shaft_strength, float time_sec, int style)
{
    if (shaft_strength <= 0.001 || lshape == 0)
        return 0.0;

    vec2 rel = pos - lpos;
    float fwd = dot(rel, emit_dir);
    if (fwd < -2.0 || fwd >= radius)
        return 0.0;

    float lat = dot(rel, tang);
    float tan_cone = sqrt(max(1.0 - cos_cone * cos_cone, 0.0)) / max(cos_cone, 0.08);
    float beam_hw = (lshape == 2 ? half_w : 2.5) + max(fwd, 0.0) * tan_cone * 0.92;
    float u_lat = lat / max(beam_hw, 1.0);
    if (abs(u_lat) >= 1.06)
        return 0.0;

    float t_slow = (style == 1) ? (floor(time_sec * 10.0) / 10.0) : time_sec;
    /* Subtle windowpane / dust-curtain fluted rays across the beam width. */
    float rays = 0.68 + 0.18 * cos(u_lat * 9.42478) + 0.14 * sin(u_lat * 15.708 + t_slow * 0.42);
    float side_env = 1.0 - smoothstep(0.60, 1.06, abs(u_lat));
    float fwd_in = smoothstep(-1.5, 8.0, fwd);
    float fwd_out = pow(clamp(1.0 - fwd / max(radius, 1.0), 0.0, 1.0), 1.35);
    float veil = 0.90 + 0.10 * sin(fwd * 0.085 - t_slow * 0.70 + u_lat * 3.1);
    return shaft_strength * rays * side_env * fwd_in * fwd_out * veil * 0.34;
}

/* World-space swaying sunlit leaf gaps (komorebi) for forested/canopy maps.
 * Returns 0.0 in deep leaf shade and 1.0 inside sunlit canopy openings. */
float eval_canopy_dapple(vec2 world_pos, float time_sec, int style)
{
    float t_sway = (style == 1) ? (floor(time_sec * 12.0) / 12.0) : time_sec;
    vec2 p1 = world_pos * 0.058 + vec2(sin(t_sway * 0.55) * 0.22, cos(t_sway * 0.43) * 0.16);
    vec2 p2 = vec2(world_pos.x * 0.041 - world_pos.y * 0.032,
                   world_pos.x * 0.032 + world_pos.y * 0.041)
            + vec2(cos(t_sway * 0.37) * 0.18, sin(t_sway * 0.49) * 0.14);

    float l1 = sin(p1.x + sin(p1.y * 1.3) * 0.80) * cos(p1.y + cos(p1.x * 1.1) * 0.70);
    float l2 = sin(p2.x * 1.4 - cos(p2.y * 1.2) * 0.65) * cos(p2.y * 1.3 + sin(p2.x * 0.9) * 0.65);
    return smoothstep(-0.18, 0.36, l1 * 0.58 + l2 * 0.42);
}
