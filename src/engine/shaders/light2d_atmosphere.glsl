/* light2d_atmosphere.glsl: volumetric light shafts (procedural fluted + 1D RGBA occluder
 * profiles with pre-convolved penumbra blur rows in tc1) and world-space dappled forest
 * canopy lighting (komorebi) for light2d.frag.
 */

/* Samples a registered 1D RGBA occluder profile (slot 1..15) at normalized U and blur row 0..7.
 * rgb = chromatic filter tint (e.g. stained glass), a = light transmittance. */
vec4 sample_shaft_profile(int slot, float u_coord, float blur_row, uint wrap_mask)
{
    float v = (float(slot * 8) + 0.5 + clamp(blur_row, 0.0, 7.0)) * (1.0 / 128.0);
    if ((wrap_mask & (1u << uint(slot))) != 0u)
        return textureLod(tc1, vec2(u_coord, v), 0.0);
    if (u_coord < 0.0 || u_coord > 1.0)
        return vec4(1.0, 1.0, 1.0, 0.0);
    return textureLod(tc1, vec2(clamp(u_coord, 0.5 / 64.0, 63.5 / 64.0), v), 0.0);
}

/* Evaluates a SPOT (1) or AREA (2) volumetric shaft / gobo projection field at `pos`.
 * Slot 0 uses the built-in procedural fluted cosine/sine wave (zero texture fetches).
 * Slots 1..15 read the CPU pre-convolved 64x128 penumbra atlas bound on tc1.
 * Returns false if `pos` is outside the beam aperture/reach. */
bool eval_shaft_field(vec2 pos, vec2 lpos, vec2 emit_dir, vec2 tang,
                      int lshape, float half_w, float cos_cone, float radius,
                      float shaft_str, float shaft_con, float shaft_streaks,
                      int prof_id, int sec_id, int motion, bool mirror,
                      float blur_rate, float uv_scale, float uv_offset,
                      uint wrap_mask, float time_sec, int style,
                      out vec3 out_tint, out float out_trans,
                      out float out_env, out float out_air)
{
    out_tint = vec3(1.0);
    out_trans = 1.0;
    out_env = 0.0;
    out_air = 0.0;
    if (lshape == 0)
        return false;

    vec2 rel = pos - lpos;
    float fwd = dot(rel, emit_dir);
    if (fwd < -2.0 || fwd >= radius)
        return false;

    float lat = dot(rel, tang);
    float tan_cone = sqrt(max(1.0 - cos_cone * cos_cone, 0.0)) / max(cos_cone, 0.08);
    float beam_hw = (lshape == 2 ? half_w : 2.5) + max(fwd, 0.0) * tan_cone * 0.92;
    float u_lat = lat / max(beam_hw, 1.0);
    if (abs(u_lat) >= 1.04)
        return false;

    float t_slow = (style == 1) ? (floor(time_sec * 10.0) / 10.0) : time_sec;
    float v_dist = clamp(fwd / max(radius, 1.0), 0.0, 1.0);
    float side_env = 1.0 - smoothstep(0.62, 1.04, abs(u_lat));
    float fwd_in = smoothstep(-1.5, 7.0, fwd);
    float fwd_out = pow(1.0 - v_dist, 1.32);
    out_env = side_env * fwd_in * fwd_out;

    if (prof_id == 0) {
        /* Slot 0: built-in procedural fluted sunlit fingers separated by darker streaks. */
        float freq = max(shaft_streaks, 2.0) * 3.14159265;
        float w1 = cos(u_lat * freq);
        float w2 = sin(u_lat * (freq * 1.58) + 0.75 + t_slow * 0.24);
        float raw_band = w1 * 0.72 + w2 * 0.28;
        float streak_band = smoothstep(-0.35, 0.62, raw_band);
        float rays = mix(1.0, 0.06 + 1.18 * streak_band, clamp(shaft_con, 0.0, 1.0));
        float veil = 0.92 + 0.08 * sin(fwd * 0.075 - t_slow * 0.55 + u_lat * 2.6);
        out_tint = vec3(1.0);
        out_trans = streak_band;
        out_air = shaft_str * rays * out_env * veil * 0.36;
        return true;
    }

    float u01 = u_lat * 0.5 + 0.5;
    if (mirror)
        u01 = 1.0 - u01;
    float u_base = (u01 - 0.5) * uv_scale + 0.5 + uv_offset;
    float blur_row = clamp(pow(v_dist, 0.85) * blur_rate * 7.0, 0.0, 7.0);
    if (style == 1)
        blur_row = floor(blur_row * 2.0 + 0.5) * 0.5;

    float veil = 1.0;
    if (motion == 1) {
        /* DUAL_SWAY: opposing-phase ribbon sway across the beam (2 fetches). */
        int sec_slot = (sec_id > 0) ? sec_id : prof_id;
        float sway = 0.075 * (0.30 + 0.70 * v_dist);
        float s1 = sin(t_slow * 1.15 + v_dist * 1.35) * sway;
        float s2 = sin(t_slow * 0.83 + 2.1 - v_dist * 1.10) * sway * 1.15;
        vec4 p1 = sample_shaft_profile(prof_id, u_base + s1, blur_row, wrap_mask);
        vec4 p2 = sample_shaft_profile(sec_slot, (u_base - 0.5) * 0.94 + 0.5 + s2,
                                       min(blur_row + 0.8, 7.0), wrap_mask);
        out_tint = p1.rgb * mix(vec3(1.0), p2.rgb, 0.45);
        out_trans = p1.a * mix(0.32, 1.0, p2.a);
        veil = 0.90 + 0.10 * sin(fwd * 0.06 - t_slow * 1.10 + u_lat * 2.2);
    } else if (motion == 2) {
        /* OVERLAY_DRIFT: static primary x soft continuously wrapping secondary drift (2 fetches). */
        int sec_slot = (sec_id > 0) ? sec_id : prof_id;
        float drift = t_slow * 0.11;
        uint drift_wrap = wrap_mask | (1u << uint(sec_slot));
        vec4 p1 = sample_shaft_profile(prof_id, u_base, blur_row, wrap_mask);
        vec4 p2 = sample_shaft_profile(sec_slot, u_base * 0.85 + drift,
                                       min(blur_row + 1.4, 7.0), drift_wrap);
        out_tint = p1.rgb * mix(vec3(1.0), p2.rgb, 0.50);
        out_trans = p1.a * mix(0.30, 1.0, p2.a);
    } else if (motion == 3) {
        /* SWELL: single-fetch profile with rolling atmospheric brightness swell. */
        vec4 p1 = sample_shaft_profile(prof_id, u_base, blur_row, wrap_mask);
        float swell = 0.62 + 0.26 * sin(t_slow * 0.95 - v_dist * 2.0)
                    + 0.12 * sin(t_slow * 0.53 + u_lat * 1.6);
        out_tint = p1.rgb;
        out_trans = p1.a * clamp(swell, 0.25, 1.0);
        veil = 0.86 + 0.14 * sin(t_slow * 0.95 - v_dist * 2.4);
    } else {
        /* NONE: crisp static architectural aperture (1 fetch). */
        vec4 p1 = sample_shaft_profile(prof_id, u_base, blur_row, wrap_mask);
        out_tint = p1.rgb;
        out_trans = p1.a;
    }

    float rays = mix(1.0, 0.08 + 1.12 * out_trans, clamp(shaft_con, 0.0, 1.0));
    out_air = shaft_str * rays * out_env * veil * 0.36;
    return true;
}

/* Samples a registered 2D RGBA projected gobo (slot 1..15) in the 256x256 (4x4) atlas on tc2.
 * rgb = chromatic filter tint (e.g. stained glass), a = light transmittance. */
vec4 sample_gobo_atlas(int slot, vec2 uv)
{
    if (slot <= 0 || uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0)
        return vec4(0.0);
    float tx = float(slot & 3) * 64.0;
    float ty = float(slot >> 2) * 64.0;
    vec2 px = vec2(tx, ty) + clamp(uv, 0.0, 1.0) * 63.0 + 0.5;
    return textureLod(tc2, px * (1.0 / 256.0), 0.0);
}

/* Evaluates a 2D projected gobo landing patch in normalized beam depth [gobo_start, gobo_end].
 * v is flipped so the bottom sill lands nearest the emitter and an arched apex projects furthest. */
bool eval_gobo_patch(vec2 pos, vec2 lpos, vec2 emit_dir, vec2 tang,
                     int lshape, float half_w, float cos_cone, float radius,
                     int gobo_slot, float gobo_start, float gobo_end, float gobo_width,
                     float gobo_angle_deg, float gobo_offset_x,
                     bool mirror, out vec3 out_tint, out float out_trans, out float out_mask)
{
    out_tint = vec3(1.0);
    out_trans = 0.0;
    out_mask = 0.0;
    if (gobo_slot <= 0 || lshape == 0)
        return false;

    vec2 g_dir = emit_dir;
    vec2 g_tang = tang;
    if (abs(gobo_angle_deg) >= 0.05) {
        float ar = gobo_angle_deg * 0.01745329252;
        float ca = cos(ar);
        float sa = sin(ar);
        g_dir = emit_dir * ca + tang * sa;
        g_tang = vec2(-g_dir.y, g_dir.x);
    }

    vec2 rel = (pos - lpos) - tang * gobo_offset_x;
    float fwd = dot(rel, g_dir);
    float s_dist = gobo_start * radius;
    float e_dist = gobo_end * radius;
    if (fwd < s_dist || fwd > e_dist)
        return false;

    float v_gobo = (fwd - s_dist) / max(e_dist - s_dist, 1.0);
    float tan_cone = sqrt(max(1.0 - cos_cone * cos_cone, 0.0)) / max(cos_cone, 0.08);
    float patch_hw = ((lshape == 2 ? half_w : 2.5) + max(fwd, 0.0) * tan_cone * 0.92) * gobo_width;
    float u_lat = dot(rel, g_tang) / max(patch_hw, 1.0);
    if (abs(u_lat) > 1.0)
        return false;

    float u = u_lat * 0.5 + 0.5;
    if (mirror)
        u = 1.0 - u;
    float v = 1.0 - v_gobo;
    vec4 g = sample_gobo_atlas(gobo_slot, vec2(u, v));
    float fu = smoothstep(0.0, 0.05, min(u, 1.0 - u));
    float fv = smoothstep(0.0, 0.05, min(v_gobo, 1.0 - v_gobo));
    out_tint = g.rgb;
    out_trans = g.a;
    out_mask = fu * fv;
    return true;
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
