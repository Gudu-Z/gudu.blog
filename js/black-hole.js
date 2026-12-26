/* A thin, optically thick disk around a Schwarzschild black hole.
 * Distances are in Schwarzschild radii (Rs = 1). The cartesian form of
 * the null-orbit equation is integrated with velocity Verlet:
 * d²r/dλ² = -3/2 |r × v|² r / |r|⁵.
 * This is a finite-step visual model, with an intentionally illustrated
 * emission palette; it is not a scientific radiative-transfer solver.
 */
(() => {
  'use strict';

  const vertexSource = `
    attribute vec2 a_position;
    varying vec2 v_uv;
    void main() {
      v_uv = a_position * 0.5 + 0.5;
      gl_Position = vec4(a_position, 0.0, 1.0);
    }
  `;

  const sceneSource = `
    precision highp float;
    varying vec2 v_uv;
    uniform vec2 u_resolution;
    uniform vec4 u_crop;
    uniform vec2 u_pointer;
    uniform vec4 u_quiet;
    uniform float u_time;
    uniform float u_ink;
    uniform float u_chapter;
    // How far the camera looks up from the hole, in radians (see setPitch).
    uniform float u_pitch;
    uniform float u_day;
    #ifdef THEME_LENS
      uniform vec4 u_switch; // variant, elapsed fraction, towards day, daylight
      uniform float u_afterimage;
      uniform vec4 u_wave;   // radius, falloff, deflection and pixel size in screen units
      float localDay;
      #ifdef THEME_PREVIEW
        uniform vec4 u_jet; // bent ray, reach (Rs), nozzle radius (Rs), physical half-angle
        uniform sampler2D u_catalogue;
      #endif
      #define u_day localDay
    #endif
    #ifdef BEAM
      // During the day/night switch (js/theme-jets.js) each pixel takes its
      // theme from the beam's mask instead: day where the beam is seen, night
      // everywhere else. Everything below reads it wherever it reads u_day.
      uniform sampler2D u_beamMask;
      float beamDay = 0.0;
      #define u_day beamDay
    #endif
    #ifdef ORBIT
      // The debug page's camera: inclination from the spin axis, azimuth and
      // screen roll in radians, then distance in Rs.
      uniform vec4 u_orbit;
    #endif
    uniform sampler2D u_inkAtlas;
    uniform sampler2D u_inkLight;
    uniform sampler2D u_starSky;
    uniform float u_starInset;
    #define PI 3.14159265359

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
    }
    // Integral of a periodic pulse over a pixel's 1D footprint, including
    // multiple lanes. Its mean remains duty, at every resolution.
    float laneIntegral(float x, float duty) {
      return floor(x) * duty + clamp(fract(x) - 0.5 + duty * 0.5, 0.0, duty);
    }
    float filteredLane(float phase, float duty, vec2 gradient) {
      float width = max(dot(abs(gradient), vec2(1.0)), 0.015);
      float coverage = (laneIntegral(phase + width * 0.5, duty)
        - laneIntegral(phase - width * 0.5, duty)) / width;
      // Filter each harmonic against both screen axes. A pulse's base
      // frequency alone misses the fine edges that alias before the lanes do.
      float frequency = max(abs(gradient.x), abs(gradient.y));
      float filtered = max(smoothstep(0.04, 0.08, frequency), smoothstep(0.5, 1.0, frequency / duty));
      if (filtered == 0.0) return coverage;
      // A positive, normalized Fejer kernel avoids negative Fourier ringing.
      // Clipping that ringing would recreate the frequencies just removed.
      float bandwidth = min(17.0, 0.48 / max(frequency, 0.0001));
      float bandLimited = duty;
      for (int harmonic = 1; harmonic <= 16; harmonic++) {
        float n = float(harmonic);
        if (n >= bandwidth) break;
        float weight = exp(-2.0 * PI * PI * 0.0625 * n * n * dot(gradient, gradient))
          * max(0.0, 1.0 - n / bandwidth);
        bandLimited += 2.0 * sin(PI * n * duty) / (PI * n)
          * cos(2.0 * PI * n * (fract(phase) - 0.5)) * weight;
      }
      // Blend by both spacing and actual strand width. Widely spaced lines
      // can still be narrower than a pixel; resolved strands keep their profile.
      return mix(coverage, bandLimited, filtered);
    }
    vec3 acceleration(vec3 p, float h2) {
      float r2 = dot(p, p);
      return -1.5 * h2 * p / (r2 * r2 * sqrt(r2));
    }
    float orbitalRibbon(float r, float phi, float radialVariance, float angularVariance,
        float covariance, float center, float offset) {
      float width = 0.05 + center * 0.023;
      float filteredWidth = sqrt(width * width + radialVariance);
      float distanceInWidths = (r - center) / filteredWidth;
      // Outside its narrow annulus the arc contributes less than 1/25000.
      // Skip its angular work instead of evaluating three arcs at every hit.
      if (abs(distanceInWidths) > 4.5) return 0.0;
      float radial = exp(-0.5 * distanceInWidths * distanceInWidths) * width / filteredWidth;
      // Each short-lived ribbon fades completely before its bounded age wraps.
      // This retains differential rotation without winding finer forever.
      float age = mod(u_time + offset, 24.0);
      float envelope = pow(sin(PI * age / 24.0), 2.0);
      float phase = phi - offset * 1.7 - age * 3.2 / pow(r, 1.5);
      float shear = age * 4.8 / pow(r, 2.5);
      float variance = max(0.0, angularVariance + shear * shear * radialVariance
        + 2.0 * shear * covariance);
      // Exact four-harmonic raised cosine, filtered before adding radiance.
      // Its angular integral is constant as the highlight moves around the disk.
      // Recurrences keep the same four harmonics with one cos and one exp.
      float c1 = cos(phase), c2 = 2.0 * c1 * c1 - 1.0;
      float c3 = 2.0 * c1 * c2 - c1, c4 = 2.0 * c2 * c2 - 1.0;
      float a1 = exp(-0.5 * variance), a2 = a1 * a1;
      float a4 = a2 * a2, a8 = a4 * a4;
      float arc = (70.0 + 112.0 * c1 * a1 + 56.0 * c2 * a4
        + 16.0 * c3 * a8 * a1 + 2.0 * c4 * a8 * a8) / 256.0;
      return radial * envelope * arc;
    }
    vec3 diskEmission(vec3 p, vec3 ray, vec3 pointDx, vec3 pointDy) {
      float r = length(p.xz);
      float phi = atan(p.z, p.x);
      vec2 radialGradient = vec2(dot(p.xz, pointDx.xz), dot(p.xz, pointDy.xz)) / r;
      vec2 angularGradient = vec2(p.x * pointDx.z - p.z * pointDx.x,
        p.x * pointDy.z - p.z * pointDy.x) / (r * r);
      float radialFootprint = max(dot(abs(radialGradient), vec2(1.0)), 0.0001);
      // Continuous orbital filaments, grouped by radius with breathing room
      // between bundles. Periodic angular coordinates avoid a texture seam.
      float phase = phi - u_time * 3.2 / pow(r, 1.5);
      vec2 phaseGradient = angularGradient + (4.8 * u_time / pow(r, 2.5)) * radialGradient;
      // Gentle coherent bends preserve the existing bundles and line count.
      // These broad modes stay resolved even after a long-running animation.
      float bendPhase = phi * 2.0 + r * 0.65 - u_time * 0.12;
      float curlPhase = phi * 3.0 - r * 0.9 + u_time * 0.075;
      vec2 bendGradient = angularGradient * 2.0 + radialGradient * 0.65;
      vec2 curlGradient = angularGradient * 3.0 - radialGradient * 0.9;
      float bendFilter = exp(-0.5 * dot(bendGradient, bendGradient));
      float curlFilter = exp(-0.5 * dot(curlGradient, curlGradient));
      float laneRadius = r + 0.028 * sin(bendPhase) * bendFilter + 0.014 * sin(curlPhase) * curlFilter;
      vec2 laneGradient = radialGradient + 0.028 * cos(bendPhase) * bendFilter * bendGradient
        + 0.014 * cos(curlPhase) * curlFilter * curlGradient;
      float bundles = 0.5 + 0.5 * cos(laneRadius * 2.35)
        * exp(-0.5 * pow(radialFootprint * 2.35, 2.0));
      // Shear eventually compresses the small orbital ripples below a pixel.
      // Filter those ripples BEFORE they warp the main radial bands, otherwise
      // a long-running animation can turn stable strands into checkerboard noise.
      float warpPhase = phase * 2.0 + r * 1.4;
      vec2 warpGradient = phaseGradient * 2.0 + radialGradient * 1.4;
      float warpFilter = exp(-0.5 * dot(warpGradient, warpGradient));
      float phaseFilter = exp(-0.5 * dot(phaseGradient, phaseGradient));
      float streakPhase = laneRadius * 25.0 + 6.2 * sin(laneRadius * 2.35) + 0.9 * sin(laneRadius * 5.0)
        + 0.65 * sin(warpPhase) * warpFilter + 0.25 * sin(phase) * phaseFilter;
      float widthPhase = phi * 3.0 + r * 1.3 - u_time * 0.15;
      vec2 widthGradient = angularGradient * 3.0 + radialGradient * 1.3;
      float widthVariation = 1.0 + 0.12 * sin(widthPhase) * exp(-0.5 * dot(widthGradient, widthGradient));
      float laneWidth = mix(0.020, 0.072, bundles) * widthVariation;
      vec2 streakGradient = (25.0 + 14.57 * cos(laneRadius * 2.35) + 4.5 * cos(laneRadius * 5.0)) * laneGradient
        + 0.65 * cos(warpPhase) * warpFilter * warpGradient
        + 0.25 * cos(phase) * phaseFilter * phaseGradient;
      // Chapters view the disk at about a third of the hero's focal length.
      // Every third strand, three times as wide on the disk, keeps the hero's
      // on-screen weight and spacing there instead of all strands averaging
      // into a flat band. Both patterns pass through their shared mean
      // coverage midway through the camera move, so one filter serves both.
      float lanes = u_chapter < 0.5 ? 1.0 : 3.0;
      float filament = filteredLane(streakPhase / (2.0 * PI * lanes), laneWidth * 2.0,
        streakGradient / (2.0 * PI * lanes));
      filament = mix(filament, laneWidth * 2.0, 1.0 - smoothstep(0.0, 0.2, abs(u_chapter - 0.5)));
      float radialVariance = dot(radialGradient, radialGradient) / 12.0;
      float angularVariance = dot(angularGradient, angularGradient) / 12.0;
      float covariance = dot(radialGradient, angularGradient) / 12.0;
      float ribbons = orbitalRibbon(r, phi, radialVariance, angularVariance, covariance, 4.6, 3.7)
        + orbitalRibbon(r, phi, radialVariance, angularVariance, covariance, 6.8, 12.1)
        + orbitalRibbon(r, phi, radialVariance, angularVariance, covariance, 8.9, 20.6);
      // Local material highlights move; the broad illumination stays stationary.
      float flow = 1.0 + 0.8 * ribbons;

      // Local orbital velocity; -ray is the emitted photon's direction.
      vec3 tangent = normalize(vec3(-p.z, 0.0, p.x));
      float beta = sqrt(0.5 / (r - 1.0));
      float doppler = sqrt(1.0 - beta * beta) /
        (1.0 - beta * dot(tangent, normalize(-ray)));
      float shift = doppler * sqrt(1.0 - 1.0 / r);
      float heat = pow(3.0 / r, 0.75) * pow(max(0.001, 1.0 - sqrt(3.0 / r)), 0.25);
      float observedHeat = heat * shift;

      // Warm white carries the light, with pale amber only in cooler lanes.
      vec3 amber = vec3(1.0, 0.77, 0.48);
      vec3 pearl = vec3(1.0, 0.92, 0.79);
      vec3 white = vec3(1.0, 0.98, 0.93);
      vec3 color = mix(amber, pearl, smoothstep(0.12, 0.32, observedHeat));
      color = mix(color, white, smoothstep(0.30, 0.58, observedHeat));
      float innerEdge = smoothstep(3.0, 3.35, r);
      // The outer falloff belongs to surface coverage (traceLayers), rather
      // than darkening an opaque annulus that would mask the background.
      // Compress the Doppler contrast for balanced left/right readability.
      float balancedShift = mix(1.0, clamp(shift, 0.55, 1.65), 0.27);
      float energy = 2.5 * pow(3.0 / r, 1.18) * balancedShift;
      // A soft outer lip joins the disk through a wider, dimmer light shoulder.
      // Keep the near edge subdued so it does not read as a separate outline.
      // Both profiles preserve energy as their pixel footprint changes.
      float rimWidth = 0.070;
      float filteredWidth = sqrt(rimWidth * rimWidth + radialFootprint * radialFootprint / 12.0);
      float rim = exp(-0.5 * pow((r - 10.38) / filteredWidth, 2.0)) * rimWidth / filteredWidth;
      float shoulderWidth = 0.28;
      float filteredShoulder = sqrt(shoulderWidth * shoulderWidth + radialFootprint * radialFootprint / 12.0);
      float shoulder = exp(-0.5 * pow((r - 10.15) / filteredShoulder, 2.0)) * shoulderWidth / filteredShoulder;
      float edgeFacing = 0.72 - 0.22 * sin(phi);
      vec3 edgeLight = mix(pearl, white, 0.35) * (rim * 0.40 + shoulder * 0.15) * edgeFacing;
      // Keep the disk luminous after removing the false brightness introduced
      // by tone-mapping an already averaged stripe. Endpoints retain soft highlights.
      const float diskExposure = 1.80;
      vec3 baseLight = (color * energy * (0.040 + 0.090 * bundles + 0.055 * (flow - 1.0)) * innerEdge + edgeLight) * diskExposure;
      vec3 strandLight = color * energy * (0.34 + 1.38 * bundles) * flow * innerEdge * diskExposure;
      // Integrate displayed radiance: applying the nonlinear tone curve AFTER
      // averaging narrow stripes recreates harmonics and changes their mean.
      vec3 baseColor = 1.0 - exp(-baseLight * 1.45);
      vec3 strandColor = 1.0 - exp(-(baseLight + strandLight) * 1.45);
      return mix(baseColor, strandColor, filament);
    }
    // Daylight inverts the disk's colors: its light strands become ink on
    // paper. The shadow, black at night, turns pure white (in shadeHit).
    vec3 daylight(vec3 color) {
      return mix(color, 1.0 - color, u_day);
    }
    float pigmentNoise(vec2 p) {
      vec2 cell = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(cell), hash(cell + vec2(1.0, 0.0)), f.x),
        mix(hash(cell + vec2(0.0, 1.0)), hash(cell + vec2(1.0)), f.x), f.y);
    }
    vec4 inkEmission(vec3 p, vec3 pointDx, vec3 pointDy, float order, vec3 ray) {
      float r = length(p.xz);
      float phi = atan(p.z, p.x);
      // A complete polar material sampled at real ray/surface intersections.
      // All illustrated image orders share a continuous angular coordinate.
      // A constant angular velocity keeps flowing indefinitely without winding
      // the brush fibres into subpixel radial shear. One orbit takes 52.36 s.
      float turn = (u_time - 12.0) * 0.12 / (2.0 * PI);
      vec2 uv = vec2(phi / (2.0 * PI) + 0.5 - turn, (r - 1.85) / 10.15);
      vec2 dr = vec2(dot(p.xz, pointDx.xz), dot(p.xz, pointDy.xz)) / r;
      vec2 dp = vec2(p.x * pointDx.z - p.z * pointDx.x,
        p.x * pointDy.z - p.z * pointDy.x) / (r * r * 2.0 * PI);
      vec4 pigment = vec4(0.5);
      vec3 movingLight = vec3(0.5), fixedLight = vec3(0.5);
      #ifdef HAS_TEXTURE_LOD
        // Explicit chart derivatives stay continuous across atan's seam and
        // remain defined at ray-march / material branch boundaries.
        pigment = texture2DGradEXT(u_inkAtlas, uv, vec2(dp.x, dr.x / 10.15), vec2(dp.y, dr.y / 10.15));
        movingLight = texture2DGradEXT(u_inkLight, uv, vec2(dp.x, dr.x / 10.15), vec2(dp.y, dr.y / 10.15)).rgb;
        fixedLight = texture2DGradEXT(u_inkLight, vec2(uv.x + turn, uv.y),
          vec2(dp.x, dr.x / 10.15), vec2(dp.y, dr.y / 10.15)).rgb;
      #endif
      vec3 rawPigment = pigment.rgb;
      // Advect pigment detail through a stationary illumination field. Correct
      // each image order before blending so their light levels never mix.
      pigment.rgb *= max(fixedLight, vec3(0.02)) / max(movingLight, vec3(0.02));
      // The illustration gives its lensed arc a distinct brush treatment.
      // Preserve each painted treatment on the same rotating polar surface.
      float arcBlend = smoothstep(-0.22, 0.22, dot(normalize(p), normalize(ray)));
      float painted = order < 1.5 ? mix(pigment.r, pigment.g, arcBlend) : pigment.b;
      float rawPainted = order < 1.5 ? mix(rawPigment.r, rawPigment.g, arcBlend) : rawPigment.b;
      float brushAngle = phi - (u_time - 12.0) * 0.12;
      vec2 materialPoint = r * vec2(cos(brushAngle), sin(brushAngle));
      float coarse = pigmentNoise(materialPoint * 3.2);
      float footprint = max(length(pointDx.xz), length(pointDy.xz));
      float fine = mix(0.5, pigmentNoise(materialPoint * 21.0), exp(-footprint * footprint * 440.0));
      // Pigment breaks on the paper in irregular islands, while broad strokes
      // remain continuous. This grain follows the orbit instead of boiling.
      float dry = smoothstep(0.27, 0.61, coarse * 0.65 + fine * 0.35);
      float density = clamp(painted * mix(0.95, 1.04, dry), 0.0, 0.99);
      vec3 color = vec3(1.06, 1.0, 0.88) * density;
      // Discontinuous dry-brush ends belong to the rotating material itself.
      // Lighting changes the ink's color, never its holes or silhouette.
      float edgeRadius = 11.1 + (rawPainted - 0.5) * 0.6 + (coarse - 0.5) * 1.1
        + 0.30 * sin(brushAngle * 3.0) + 0.16 * sin(brushAngle * 7.0 + 1.1);
      float edgeWidth = max(0.08, dot(abs(dr), vec2(1.0)) * 0.65);
      float outline = 1.0 - smoothstep(edgeRadius - edgeWidth, edgeRadius + edgeWidth, r);
      float wash = (1.0 - smoothstep(10.7, 11.95, r)) * 0.18;
      float coverage = max(outline, wash)
        * mix(1.0, smoothstep(0.016, 0.07, rawPainted), smoothstep(7.5, 9.5, r))
        * (1.0 - smoothstep(11.5, 12.0, r));
      return vec4(color * coverage, coverage);
    }
    float inkHeight(vec3 p) {
      float r = length(p.xz);
      float phase = atan(p.z, p.x) - (u_time - 12.0) * 0.12;
      return (0.075 * sin(phase * 3.0 + r * 0.65)
        + 0.035 * sin(phase * 7.0 - r)) * smoothstep(3.0, 7.0, r);
    }
    vec3 distantStars(vec3 direction) {
      vec2 sky = vec2(atan(direction.z, direction.x), asin(clamp(direction.y, -1.0, 1.0)));
      vec2 grid = sky * 135.0;
      vec2 cell = floor(grid);
      float seed = hash(cell);
      vec2 center = vec2(hash(cell + 2.1), hash(cell + 7.8));
      float star = (1.0 - smoothstep(0.012, 0.075, length(fract(grid) - center))) * step(0.986, seed);
      return vec3(0.45, 0.53, 0.65) * star * 0.6;
    }
    // Every star comes from the XYZ particle pass. Explicit chart derivatives
    // keep lensed/minified stars filtered even across the longitude seam.
    vec3 minimalSky(vec3 ray, vec3 rayDx, vec3 rayDy) {
      vec3 d = normalize(ray);
      float horizontal = max(dot(d.xz, d.xz), 0.0001);
      float phi = atan(d.x, -d.z);
      float s = sin(phi * 0.5), c = cos(phi * 0.5);
      vec2 uv = vec2(atan(8.0 * s, c), atan(4.0 * d.y, sqrt(horizontal))) / PI + 0.5;
      vec2 jacobian = vec2(4.0 / (c*c + 64.0*s*s),
        4.0 / (horizontal + 16.0*d.y*d.y)) / PI;
      vec2 dx = vec2((-d.z * rayDx.x + d.x * rayDx.z) / horizontal,
        rayDx.y / sqrt(horizontal)) * jacobian;
      vec2 dy = vec2((-d.z * rayDy.x + d.x * rayDy.z) / horizontal,
        rayDy.y / sqrt(horizontal)) * jacobian;
      float interior = 1.0 - 2.0 * u_starInset;
      uv = u_starInset + uv * interior;
      dx *= interior; dy *= interior;
      #ifdef HAS_TEXTURE_LOD
        vec3 light = texture2DGradEXT(u_starSky, uv, dx, dy).rgb;
      #else
        // Called from a uniform theme branch, so implicit derivatives
        // remain defined. The padded longitude seam keeps filtering local.
        vec3 light = texture2D(u_starSky, uv).rgb;
      #endif
      // Leave genuine dark space between the compact stellar cores.
      return light;
    }
    struct RayHit {
      vec3 point;
      #ifdef THEME_PREVIEW
        vec4 jetPoint; // position and squared distance to the tapered jet
        vec4 echoPoint; // opposing pole, seen along a bent ray through the inner gap
        vec4 jetVolume; // weighted position and optical depth in the expanding sheath
        float jetDepth; // largest signed clearance along the visible ray, in Rs
        bool jetVisible; // false once this ray has entered the opaque core
        float nozzleDistance2;
      #endif
      vec3 ray;
      float alpha;
      float material;
      float order;
    };
    // Under the catalog's tilt each pixel sees the sky along the tilted
    // camera's own sight line, bent as much as the hole bent the slid view's
    // ray (seen, escaping as escaped). Both rays are local to the untilted
    // camera; the result is local to the tilted one, as the particle pass
    // charts the stars. Far from the hole nothing bends, and the hole's own
    // pixel gets its own ray back.
    vec3 tiltSky(vec3 seen, vec3 escaped) {
      float focal = 4.05 * mix(1.0, 0.34, u_chapter);
      float c = cos(u_pitch), s = sin(u_pitch);
      // The pixel's place on the untilted screen gives the tilted sight line.
      vec3 sight = normalize(vec3(focal * seen.x / -seen.z, focal * seen.y / -seen.z - focal * tan(u_pitch), -focal));
      vec3 a = vec3(seen.x, seen.y * c + seen.z * s, seen.z * c - seen.y * s);
      vec3 b = vec3(escaped.x, escaped.y * c + escaped.z * s, escaped.z * c - escaped.y * s);
      // Rodrigues' turn of a onto b, applied to the sight line; an unbent ray
      // (no axis) leaves it as it is.
      vec3 axis = cross(a, b);
      float sine = length(axis), cosine = dot(a, b);
      axis = axis / max(sine, 1e-9);
      return sight * cosine + cross(axis, sight) * sine + axis * dot(axis, sight) * (1.0 - cosine);
    }
    RayHit orientSky(RayHit hit, vec3 origin, vec3 direction, vec3 right, vec3 up, vec3 forward, float roll) {
      if (u_ink < 0.5 && hit.material < -0.5) {
        // Use the escaped light direction at every impact parameter. Blending
        // it back to the camera ray would compress images and magnification.
        vec3 backgroundRay = normalize(hit.ray);
        vec3 local = vec3(dot(backgroundRay, right), dot(backgroundRay, up), -dot(backgroundRay, forward));
        if (u_pitch != 0.0) local = tiltSky(normalize(vec3(dot(direction, right), dot(direction, up), -dot(direction, forward))), normalize(local));
        local.xy = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * local.xy;
        // The XYZ particle observer uses this unrolled local camera frame.
        hit.ray = normalize(local);
      }
      return hit;
    }
    #ifdef THEME_PREVIEW
      // Both jets have their apex at the origin. The disk lies in XZ.
      // u_wave.xy = sin and cos at the base, z = tangent of the lag
      // between the base and the outer lobe. Use world height at both poles.
      const float jetCore = 1.88;
      // The apparent capture radius hides the far jet. It is not the
      // emitting surface. A traces down to jetCore. B has no optical
      // magnification, so reveal the inner layer with signed pole tilt.
      const float jetShadow = 2.588;
      float jetOutlet(float facing) {
        float reveal = smoothstep(-0.15, 0.33, facing);
        return mix(jetShadow, jetCore, max(u_jet.x, reveal));
      }
      float jetLimb(float impact) {
        return smoothstep(jetShadow - 0.06, jetShadow, impact);
      }
      float straightOffset() {
        // A single generator from cylinder to cone. Taking the union of
        // a cylinder and a cone would leave a kink above each pole.
        return max(0.0, u_jet.z * u_wave.y - jetShadow * u_wave.x);
      }
      float jetLag(float height) {
        float t = clamp((height - jetCore) / 9.0, 0.0, 1.0);
        return u_wave.z * t * (2.0 - t);
      }
      float jetWall(vec3 q) {
        float h = abs(q.y);
        float rho = length(q.xz);
        if (u_jet.x < 0.5) return h * u_wave.x - rho * u_wave.y + straightOffset();
        float k = jetLag(h);
        float cone = h * (u_wave.x - k * u_wave.y) - rho * (u_wave.y + k * u_wave.x);
        return max(u_jet.z - rho, cone / sqrt(1.0 + k * k));
      }

      // A Verlet step can enter and leave a narrow jet between samples.
      // Clip the chord against the expanding sphere and test the extrema
      // of y² - cos²(angle) |q|² and of the cylindrical spine separately.
      void jetChord(vec3 p, vec3 d, float end, float pole, inout RayHit hit) {
        float span = dot(d, d);
        float along = dot(p, d);
        float r2Start = dot(p, p);
        float core = along * along - span * (r2Start - jetCore * jetCore);
        if (along < 0.0 && core > 0.0) {
          float entry = (-along - sqrt(core)) / span;
          if (entry < end) {
            end = max(0.0, entry);
            hit.jetVisible = false;
          }
        }
        // The charge builds at the physical outlets, including when the
        // column has yet to emerge. An occluded pole cannot light the rim.
        if (u_switch.y < 0.60 && r2Start < 13.0) {
          vec3 outlet = p - vec3(0.0, sign(p.y) * (jetCore + 0.04), 0.0);
          vec3 delta = outlet + d * clamp(-dot(outlet, d) / span, 0.0, end);
          hit.nozzleDistance2 = min(hit.nozzleDistance2, dot(delta, delta));
        }
        if (u_jet.y <= jetCore) return;
        float nearest = clamp(-along / span, 0.0, end);
        float cap = u_jet.y - length(p + nearest * d);
        if (cap < -0.85) return;
        float disc = along * along + span * (u_jet.y * u_jet.y - r2Start);
        float root = sqrt(max(0.0, disc));
        float lo = clamp((-along - root) / span, 0.0, end);
        float hi = clamp((-along + root) / span, lo, end);
        // Solve for the local tangent cone, then evaluate the moving wall
        // at the candidate itself. Light and coverage use the same profile.
        vec3 mid = p + 0.5 * (lo + hi) * d;
        float delay = jetLag(abs(mid.y));
        float c = u_wave.y + delay * u_wave.x;
        float c2 = c * c / (1.0 + delay * delay);
        float curvature = c2 * span - d.y * d.y;
        float slope = p.y * d.y - c2 * along;
        float t = curvature > 1e-8 ? clamp(slope / curvature, lo, hi)
          : (2.0 * slope > curvature * (lo + hi) ? hi : lo);
        vec3 wall = p + t * d;
        float coreT = clamp(-dot(p.xz, d.xz) / max(1e-8, dot(d.xz, d.xz)), lo, hi);
        vec3 q = p + coreT * d;
        float r2 = dot(q.xz, q.xz);
        float clearance = max(jetWall(wall), u_jet.z - sqrt(r2));
        // The leading plasma is faster on the axis. Round the nose for
        // both colour and light, then let the angular wave take over.
        if (u_switch.y < 0.389) {
          float head = smoothstep(jetCore, jetCore + 1.4, u_jet.y) * (1.0 - smoothstep(0.34, 0.389, u_switch.y));
          cap = min(cap, u_jet.y - length(q) - 2.35 * r2 * head);
        }
        hit.jetDepth = max(hit.jetDepth, min(cap, clearance));
        if (cap < 0.0) return;
        if (pole * q.y < 0.0) {
          if (r2 < hit.echoPoint.w) hit.echoPoint = vec4(q, r2);
          return;
        }
        if (r2 < hit.jetPoint.w) hit.jetPoint = vec4(q, r2);
        // Keep a density-weighted 3D location for moving filaments.
        float r = length(mid);
        float weight = (hi - lo) * sqrt(span) * smoothstep(-0.18, 0.22, jetWall(mid))
          * smoothstep(jetCore, jetCore + 0.12, r) / max(r, 1.0);
        hit.jetVolume += vec4(mid, 1.0) * weight;
      }

      // B has one rectilinear camera ray per pixel. Work at its point of
      // closest approach to avoid subtracting two large squared distances.
      // The disk still occludes the gas at the depth of the visible layer.
      void straightJet(vec3 eye, vec3 d, float pole, inout RayHit hit) {
        vec3 p = eye - d * dot(eye, d);
        float b2 = dot(p, p);
        float diskStop = max(3.6, u_jet.y);
        // Higher-order images near the photon ring lie behind the
        // outflow, even if their world-space points face the camera.
        if (hit.material > 0.5 && hit.order < 0.5) diskStop = min(diskStop, dot(hit.point, d));
        float facing = pole * eye.y / length(eye);
        float source = jetOutlet(facing);
        float stop = diskStop;
        // Reveal the back half of a grazing chord continuously. Stopping
        // every ray at its midpoint would leave a step at the photon ring.
        float gap = b2 - source * source;
        if (b2 < jetShadow * jetShadow) {
          float limit = sign(gap) * sqrt(abs(gap));
          // The rear chord clears the limb over a few pixels.
          stop = min(stop, limit + 2.0 * jetLimb(sqrt(b2)));
        }
        if (u_switch.y < 0.60) {
          vec3 outlet = p - vec3(0.0, pole * (source + 0.04), 0.0);
          // The approaching outlet scatters light around its contact.
          // Always clip that glow at the first opaque disk intersection.
          float t = min(diskStop, -dot(outlet, d));
          vec3 delta = outlet + t * d;
          float hidden = max(0.0, t - stop);
          float spill = mix(1.0, 0.08, smoothstep(0.0, 0.15, facing));
          hit.nozzleDistance2 = dot(delta, delta) + spill * hidden * hidden;
        }
        if (u_jet.y <= source) return;
        float span = sqrt(max(0.0, u_jet.y * u_jet.y - b2));
        float end = min(stop, span);
        if (end < -span) return;
        float cross2 = max(1e-8, dot(d.xz, d.xz));
        float axisT = -dot(p.xz, d.xz) / cross2;
        vec3 axis = p + axisT * d;
        vec3 q = p + clamp(axisT, -span, end) * d;
        float r2 = dot(q.xz, q.xz);
        // Maximise ±sin(a)*y - cos(a)*rho on the visible segment. Test
        // both sheets, including the end points for a wide opening.
        float k = u_wave.y * u_wave.y - d.y * d.y;
        float shift = k > 0.000001 ? u_wave.x * d.y * length(axis.xz) / sqrt(cross2 * k)
          : sign(d.y) * (abs(axisT) + span);
        vec3 north = p + clamp(axisT + shift, -span, end) * d;
        vec3 south = p + clamp(axisT - shift, -span, end) * d;
        float wall = max(jetWall(north), jetWall(south));
        float cap = u_jet.y - sqrt(b2 + min(0.0, end) * min(0.0, end));
        if (u_switch.y < 0.389) {
          float head = smoothstep(source, source + 1.4, u_jet.y) * (1.0 - smoothstep(0.34, 0.389, u_switch.y));
          cap = min(cap, u_jet.y - length(q) - 2.35 * r2 * head);
        }
        hit.jetDepth = min(cap, wall);
        // Clip visibility, never the flow coordinates. Sampling the
        // clipped endpoint would drag the fibers along the sphere.
        float axisR2 = dot(axis.xz, axis.xz);
        hit.jetPoint = vec4(axis, axisR2);
        // Length of the cylinder chord visible before the disk or core.
        // A grazing ray sees less of the sheath than of the central spine.
        float halfChord = sqrt(max(0.0, u_jet.z * u_jet.z - axisR2) / cross2);
        float path = max(0.0, min(end, axisT + halfChord) - max(-span, axisT - halfChord));
        float weight = smoothstep(-0.08, 0.14, hit.jetDepth)
          * smoothstep(0.0, 0.74, mix(path, span + end, smoothstep(0.0, 0.24, u_jet.w)));
        vec3 weighted = q * weight;
        hit.jetVolume = vec4(weighted, weight);
      }
    #endif
    RayHit traceLayers(vec3 origin, vec3 direction, float skipLayers, float collectFlow) {
      RayHit hit;
      hit.point = vec3(6.0, 0.0, 0.0);
      hit.ray = direction;
      hit.alpha = 0.0;
      hit.material = 0.0;
      hit.order = 0.0;
      #ifdef THEME_PREVIEW
        hit.jetPoint = vec4(0.0, 0.0, 0.0, 1.0e6);
        hit.echoPoint = hit.jetPoint;
        float directPole = sign(direction.y * dot(origin, origin) - origin.y * dot(origin, direction));
        hit.jetVolume = vec4(0.0);
        // Only the two surface rays feed the jet. Silhouette samples and
        // derivative neighbours need the same trajectory but no volume.
        hit.jetDepth = -100.0;
        hit.nozzleDistance2 = 1.0e6;
        bool outflow = u_switch.x == 4.0 && u_switch.y > 0.08;
        hit.jetVisible = true;
        bool collect = collectFlow > 0.5 && (u_switch.x == 2.0 || outflow);
      #endif
      float crossings = 0.0;
      vec3 p = origin, v = direction;
      vec3 angular = cross(p, v);
      float h2 = dot(angular, angular);
      // The ink illustration keeps its existing distant-background shortcut.
      // Minimal sky rays must all bend: a radius cutoff creates a visible seam.
      if (u_ink > 0.5 && h2 > 210.0) {
        hit.material = -1.0;
      }
      else {
        // The next point becomes the following step's origin, so its
        // acceleration can be reused without changing the Verlet trajectory.
        vec3 a = acceleration(p, h2);
        for (int i = 0; i < 180; i++) {
          float r = length(p);
          if (r < 1.015) { hit.alpha = 1.0; break; }
          if (r > 42.0) {
            hit.material = -1.0;
            hit.ray = normalize(v);
            break;
          }
          float dt = clamp(r * 0.095, 0.055, 1.8);
          vec3 next = p + v * dt + 0.5 * a * dt * dt;
          vec3 nextA = acceleration(next, h2);
          vec3 nextV = v + 0.5 * (a + nextA) * dt;
          float planeFrom = p.y, planeTo = next.y;
          #ifdef THEME_PREVIEW
            if (collect && outflow && u_jet.x > 0.5 && hit.jetVisible) {
              // Only A integrates the gas on the curved ray.
              vec3 chord = next - p;
              float end = 1.0;
              if (planeFrom * planeTo < 0.0 && skipLayers < 0.5) {
                float fraction = planeFrom / (planeFrom - planeTo);
                float radius = length(p.xz + fraction * chord.xz);
                if (radius > 3.0 && radius < 11.0) end = fraction;
              }
              float stride = length(chord);
              float limit = max(3.6, u_jet.y + stride + 0.85);
              if (dot(p, p) < limit * limit) jetChord(p, chord, end, directPole, hit);
            } else if (collect && !outflow) {
              // Original column preview.
              vec3 chord = next - p;
              float end = planeFrom * planeTo < 0.0 ? planeFrom / (planeFrom - planeTo) : 1.0;
              float cross2 = dot(chord.xz, chord.xz);
              float closest = -dot(p.xz, chord.xz);
              float along = clamp(closest / max(1e-8, cross2), 0.0, end);
              vec3 q = p + along * chord;
              // Round the two bases. Minimize the same distance used by
              // the glow, including along chords that pass below a pole.
              const float pole = 1.78;
              const float taper = 0.14;
              if (abs(q.y) < pole) {
                float anchor = p.y < 0.0 ? -pole : pole;
                along = clamp((closest + taper * (anchor - p.y) * chord.y)
                  / max(1e-8, cross2 + taper * chord.y * chord.y), 0.0, end);
                q = p + along * chord;
              }
              float widening = 1.0 + 0.11 * abs(q.y);
              float foot = max(pole - abs(q.y), 0.0);
              float distance2 = (dot(q.xz, q.xz) + taper * foot * foot) / (widening * widening);
              if (distance2 < hit.jetPoint.w) hit.jetPoint = vec4(q, distance2);
            }
          #endif
          if (u_ink > 0.5 && (abs(p.y) < 0.25 || abs(next.y) < 0.25 || p.y * next.y < 0.0)) {
            planeFrom -= inkHeight(p);
            planeTo -= inkHeight(next);
          }
          if (planeFrom * planeTo < 0.0) {
            hit.order = crossings;
            crossings += 1.0;
            float fraction = planeFrom / (planeFrom - planeTo);
            vec3 crossing = mix(p, next, fraction);
            float diskRadius = length(crossing.xz);
            if (diskRadius > mix(3.0, 1.85, u_ink) && diskRadius < mix(11.0, 12.0, u_ink)) {
              if (skipLayers > 0.5) { skipLayers -= 1.0; }
              else {
                hit.point = crossing;
                hit.ray = mix(v, nextV, fraction);
                // Separate the front disk from its outgoing, bent images. A
                // plane-crossing count alone merges the front and vaulted arc.
                hit.order = min(2.0, hit.order + step(0.0, dot(crossing, hit.ray)));
                hit.material = 1.0;
                hit.alpha = 1.0 - smoothstep(mix(9.8, 10.65, u_ink), 11.0, diskRadius);
                break;
              }
            }
          }
          p = next;
          v = nextV;
          a = nextA;
        }
      }
      #ifdef THEME_PREVIEW
        if (collect && outflow && u_jet.x < 0.5) straightJet(origin, direction, directPole, hit);
      #endif
      return hit;
    }
    RayHit traceRay(vec3 origin, vec3 direction) {
      return traceLayers(origin, direction, 0.0, 0.0);
    }
    vec3 surfaceDifferential(vec3 origin, vec3 direction, vec3 point) {
      // At an occlusion edge adjacent fragments can hit different image
      // orders. Match their physical surface before choosing the mip level;
      // otherwise a one-pixel seam samples an unrelated, heavily blurred texel.
      RayHit neighbour = traceRay(origin, direction);
      vec3 delta = neighbour.point - point;
      if (dot(delta, delta) > 0.09) {
        RayHit behind = traceLayers(origin, direction, 1.0, 0.0);
        vec3 other = behind.point - point;
        if (behind.material > 0.5 && dot(other, other) < dot(delta, delta)) delta = other;
      }
      return delta;
    }
    #ifdef THEME_PREVIEW
      // A ray just skimming the source sees little gas. Let the bright
      // spine emerge first and give the sheath a softer, longer onset.
      float jetFoot(RayHit ray, float elevation, float impact) {
        float tilt = sign(ray.jetPoint.y) * elevation;
        // Only the receding pole disappears behind the silhouette. Never
        // pull the front of the volume back out to the photon ring.
        float rear = smoothstep(0.0, 0.15, -tilt);
        float open = smoothstep(0.46, 1.08, u_jet.w);
        float width = max(u_jet.z, jetCore * u_wave.x);
        float shoulder = ray.jetPoint.w / max(0.001, width * width);
        float spine = exp(-1.9 * shoulder);
        float height = abs(ray.jetPoint.y) - jetOutlet(tilt) * u_wave.y;
        float column;
        if (u_jet.x > 0.5) {
          // Integrated along the bent ray up to its first opaque hit.
          float path = mix(0.78, 1.32, smoothstep(-0.18, 0.18, -tilt));
          column = smoothstep(0.0, mix(0.82, 0.26, spine) * path, ray.jetVolume.w);
        } else {
          // The opening cone reaches progressively lower latitudes on
          // the emitting sphere. Round its base in axial coordinates.
          float neck = smoothstep(-0.16, 0.27, height - 0.28 * shoulder);
          column = neck * ray.jetVolume.w;
        }
        float inside = smoothstep(0.0, mix(0.21, 0.08, spine) + 0.20 * open, ray.jetDepth);
        // The approaching sheath fills out along the jet, independently
        // of the circular shadow behind it. Only the far side crosses the
        // silhouette. Use the same falloff for the light and theme mask.
        // When the cone reaches the disk, the closest point on its axis
        // can jump between lensed images. The wide front is radial then.
        float rim = smoothstep(jetShadow, jetShadow + 0.22, impact);
        float rise = mix(smoothstep(0.14, 1.46, height), rim, open);
        // The visible chord already rounds the contact at the source.
        // Preserve the full cylinder above it, even inside the shadow.
        float front = mix(inside * mix(column, 1.0, open), 1.0, rise);
        float limb = jetLimb(impact) * smoothstep(0.0, 0.31, ray.jetVolume.w);
        float back = mix(inside * mix(limb, 1.0, open), 1.0, rim);
        return mix(mix(front, back, rear), 1.0, smoothstep(0.84, 0.92, u_switch.y));
      }
      float jetDiskCover(vec3 point) {
        // The emitting disk has a thin atmosphere on both faces. It meets
        // the expanding volume just before the equatorial plane does.
        vec3 skin = point;
        skin.y = 0.24 + 0.015 * length(point.xz);
        float gap = min(jetWall(skin), u_jet.y - length(skin));
        return smoothstep(-0.14, 0.14, gap);
      }
      float jetGlow(float depth) {
        return smoothstep(-0.090, 0.0, depth);
      }
      // A faint chord can graze the jet before the ray reaches the disk.
      // Attenuate only the extra glow found by looking through the rim.
      float jetTransmission(float front, float behind, float alpha) {
        float nearGlow = jetGlow(front);
        float totalGlow = jetGlow(behind);
        return 1.0 - alpha * max(0.0, totalGlow - nearGlow) / max(0.0001, totalGlow);
      }
    #endif
    vec4 shadeHit(RayHit hit, vec3 pointDx, vec3 pointDy, vec4 skyLight) {
      vec3 emission = vec3(0.0);
      float alpha = hit.alpha;
      if (u_ink > 0.5 && hit.material > 0.5) return inkEmission(hit.point, pointDx, pointDy, hit.order, hit.ray);
      if (hit.material > 0.5) return vec4(daylight(diskEmission(hit.point, hit.ray, pointDx, pointDy)) * alpha, alpha);
      // Rays the hole captured: the black shadow at night, the white one by
      // day. The ink painting keeps its black shadow.
      if (hit.material > -0.5) return vec4(vec3(u_day * (1.0 - u_ink)) * alpha, alpha);
      if (hit.material < -0.5) {
        if (u_ink < 0.5) return skyLight;
        emission = distantStars(hit.ray);
        alpha = max(emission.r, max(emission.g, emission.b));
      }
      emission = 1.0 - exp(-emission * 1.45);
      return vec4(emission * alpha, alpha);
    }
    void main() {
      #ifdef BEAM
        beamDay = texture2D(u_beamMask, v_uv).r;
      #endif
      float aspect = u_resolution.x / u_resolution.y;
      vec2 sceneUV = u_crop.xy + v_uv * u_crop.zw;
      vec2 cameraPointer = u_pointer * (1.0 - u_chapter);
      // Move the existing camera composition into the visible stage's centre.
      // The virtual figure rectangle stays fixed throughout the transition.
      vec2 screenOrigin = mix(vec2(0.50), u_crop.xy + u_crop.zw * 0.5, u_chapter);
      vec2 screen = (sceneUV - screenOrigin) * vec2(aspect, 1.0) * 2.0;
      screen -= vec2(0.06, -0.01) * u_ink * (1.0 - u_chapter);
      screen -= cameraPointer * vec2(0.012, 0.009);
      // Screen roll controls composition independently of the disk's 3D inclination.
      float screenRoll = (18.0 * (1.0 - u_chapter) + cameraPointer.x * 1.4) * PI / 180.0;
      screen = mat2(cos(screenRoll), -sin(screenRoll), sin(screenRoll), cos(screenRoll)) * screen;
      // Inclination is measured from the disk normal: 0° face-on, 90° edge-on.
      float diskInclination = (mix(81.0, 83.0, u_ink) + cameraPointer.y * 3.8) * PI / 180.0;
      float cameraDistance = 31.784430;
      // Ink parallax uses pitch, screen roll and pan. Orbiting the camera
      // around the disk normal would add apparent speed to its painted flow.
      float azimuth = cameraPointer.x * 0.10 * (1.0 - u_ink);
      vec3 origin = cameraDistance * vec3(sin(azimuth) * sin(diskInclination),
        cos(diskInclination), cos(azimuth) * sin(diskInclination));
      vec3 forward = normalize(-origin);
      vec3 right = normalize(cross(forward, vec3(0.0, 1.0, 0.0)));
      vec3 up = cross(right, forward);
      float focal = mix(4.05, 3.70, u_ink) * mix(1.0, 0.34, u_chapter);
      // The catalog's tilt slides the hole down the stage whole, as far as a
      // camera looking u_pitch higher would carry its centre; orientSky turns
      // the sky as that camera sees it. Only chapters tilt, where the beam's
      // mask never draws.
      screen.y += focal * tan(u_pitch);
      #ifdef ORBIT
        // The debug page's own camera (debug/black-hole.html) instead: it
        // orbits the hole at u_orbit's inclination from the spin axis, azimuth,
        // screen roll and distance, looking at the hole from the screen's centre.
        screen = (sceneUV - 0.5) * vec2(aspect, 1.0) * 2.0;
        screenRoll = u_orbit.z;
        screen = mat2(cos(screenRoll), -sin(screenRoll), sin(screenRoll), cos(screenRoll)) * screen;
        cameraDistance = u_orbit.w;
        origin = cameraDistance * vec3(sin(u_orbit.y) * sin(u_orbit.x), cos(u_orbit.x), cos(u_orbit.y) * sin(u_orbit.x));
        forward = normalize(-origin);
        right = normalize(cross(forward, vec3(0.0, 1.0, 0.0)));
        up = cross(right, forward);
      #endif
      #ifdef THEME_LENS
        localDay = u_switch.w;
        float tSwitch = u_switch.y;
        float toDay = u_switch.z;
        float phase = u_switch.x == 4.0 ? tSwitch : mix(1.0 - tSwitch, tSwitch, toDay);
        float radial = length(screen);
        float front = radial - u_wave.x;
        vec2 unrolled = vec2(screen.x * cos(screenRoll) - screen.y * sin(screenRoll),
                            screen.x * sin(screenRoll) + screen.y * cos(screenRoll));
        float shadowEdge = length(unrolled - vec2(u_wave.z, 0.30)) - u_wave.x;
        float axis = abs(screen.x);
        float jetSpread = smoothstep(0.30, 1.0, phase);
        #ifdef THEME_PREVIEW
          float charge = smoothstep(0.012, 0.211, phase);
          float release = smoothstep(0.222, 0.269, phase);
          float buildup = charge * (1.0 - release);
          float theta = atan(abs(screen.x), max(0.00001, abs(screen.y)));
          if (u_switch.x == 4.0 && u_jet.x > 0.5) {
            // A small contraction and recoil follows the disk, while the
            // observer and the two poles stay on the same spin axis.
            float squeeze = (0.046 + 0.040 * smoothstep(0.156, 0.22, phase)) * buildup
              - 0.023 * release * (1.0 - smoothstep(0.269, 0.39, phase));
            float offset = radial - 0.48;
            screen *= 1.0 + squeeze * exp(-offset * offset * 10.0);
          }
        #endif
        if (u_switch.x == 1.0) {
          float inside = (1.0 - smoothstep(-0.025, 0.025, front)) * smoothstep(0.075, 0.14, tSwitch);
          localDay = mix(1.0 - toDay, toDay, inside);
          float d = front / u_wave.y;
          float pulse = smoothstep(0.0, 0.10, tSwitch) * (1.0 - smoothstep(0.10, 0.30, tSwitch));
          // Shift the camera rays before tracing. The lens therefore bends
          // the orbit, the shadow silhouette and the escaping sky together.
          screen *= 1.0 + u_wave.z * exp(-d * d) / max(radial, 0.09)
            + 0.053 * pulse * exp(-18.0 * (radial - 0.33) * (radial - 0.33));
        }
      #endif
      vec3 direction = normalize(forward * focal + screen.x * right + screen.y * up);
      RayHit hit = traceLayers(origin, direction, 0.0, 1.0);
      hit = orientSky(hit, origin, direction, right, up, forward, screenRoll);
      #ifdef THEME_LENS
        bool foregroundDisk = hit.material > 0.5 && hit.order < 0.5;
      #endif
      #ifdef THEME_PREVIEW
        float jetDay = (1.0 - smoothstep(0.0, 0.055, axis - u_wave.x)) * smoothstep(0.30, 0.39, phase);
        float coneDepth = 0.0, diskFlash = 0.0, surface = 0.0, foot = 1.0;
        float polarWeight = smoothstep(0.0, 0.22, 1.57079633 - theta);
        float jetCover = 0.0;
        float jetPixel = max(0.012, 1.4 * u_wave.w * cameraDistance / focal);
        float jetImpact = length(cross(origin, direction));
        if (u_switch.x == 4.0) {
          // The silhouette and colour change use the very same ray hit.
          // The two finite lobes meet on the disk at the end of the sweep.
          float closeEquator = smoothstep(1.536, 1.57079, u_jet.w);
          float depth = hit.jetDepth + closeEquator * jetPixel;
          jetCover = smoothstep(-jetPixel, jetPixel, depth);
          coneDepth = depth * focal / cameraDistance;

          // Captured rays can see gas in front of the core. Its near pole
          // projects inside the shadow while the far pole is foreshortened.
          foot = jetFoot(hit, origin.y / cameraDistance, jetImpact);
          jetCover *= foot;

          if (hit.material > 0.5) {
            surface = hit.alpha * (1.0 - jetCover);
            float diskDay = jetDiskCover(hit.point);
            diskFlash = surface * 4.0 * diskDay * (1.0 - diskDay);
            jetCover = max(jetCover, diskDay);
          }
          localDay = mix(1.0 - toDay, toDay, jetCover);
        } else if (u_switch.x == 2.0) {
          // Light reaches the distant disk first. The near rim stays in
          // silhouette until the widening jet overtakes it.
          float delay = foregroundDisk ? max(0.0, 0.075 * hit.point.z) * (1.0 - smoothstep(0.3, 0.9, jetSpread)) : 0.0;
          float lit = 1.0 - smoothstep(-0.025, 0.055, axis + delay - u_wave.x);
          localDay = mix(jetDay, lit * smoothstep(0.30, 0.39, phase), hit.alpha);
        } else if (u_switch.x == 3.0) {
          float feather = mix(u_wave.y, 0.10, hit.alpha);
          float depth = hit.material == 0.0 ? 0.24 : 0.0;
          localDay = smoothstep(-feather, feather, shadowEdge - depth);
        }
      #endif
      vec3 pointDx = vec3(0.0), pointDy = vec3(0.0);
      vec3 skyDx = vec3(0.0), skyDy = vec3(0.0);
      vec2 screenDx = vec2(0.0), screenDy = vec2(0.0);
      float silhouetteAA = 0.0;
      #ifdef HAS_DERIVATIVES
        // Every fragment reconverges here. Never evaluate derivatives inside
        // a ray-march or a material branch with different per-pixel control flow.
        pointDx = dFdx(hit.point);
        pointDy = dFdy(hit.point);
        screenDx = dFdx(screen);
        screenDy = dFdy(screen);
        skyDx = dFdx(hit.ray);
        skyDy = dFdy(hit.ray);
        // The disk's inner silhouette lies outside the critical curve too.
        // Mark both sides of material boundaries before correcting derivatives.
        silhouetteAA = min(1.0, abs(dFdx(hit.material)) + abs(dFdy(hit.material)));
      #endif
      vec3 rayDx = normalize(forward * focal + (screen.x + screenDx.x) * right + (screen.y + screenDx.y) * up);
      vec3 rayDy = normalize(forward * focal + (screen.x + screenDy.x) * right + (screen.y + screenDy.y) * up);
      if (hit.material > 0.5) {
        // Ordinary pixels retain hardware derivatives; only discontinuities
        // need neighbouring rays, so surface filtering stays cheap and stable.
        if (dot(pointDx, pointDx) > 0.09) pointDx = surfaceDifferential(origin, rayDx, hit.point);
        if (dot(pointDy, pointDy) > 0.09) pointDy = surfaceDifferential(origin, rayDy, hit.point);
      }
      vec4 light = shadeHit(hit, pointDx, pointDy, vec4(0.0));
      // Both the minimal rim and transparent brush ends reveal the next
      // physical surface, rather than cutting a black band out of the rear arc.
      bool throughDisk = hit.material > 0.5 && light.a < 0.999;
      RayHit beneath = hit;
      if (throughDisk) beneath = orientSky(traceLayers(origin, direction, 1.0, 1.0), origin, direction, right, up, forward, screenRoll);
      #ifdef THEME_PREVIEW
        float firstDay = localDay;
        float gasVisibility = 1.0;
        if (throughDisk && u_switch.x == 4.0) {
          float depth = beneath.jetDepth + smoothstep(1.536, 1.57079, u_jet.w) * jetPixel;
          float behind = smoothstep(-jetPixel, jetPixel, depth);
          float rearFoot = jetFoot(beneath, origin.y / cameraDistance, jetImpact);
          behind *= rearFoot;
          if (beneath.material > 0.5) behind = max(behind, jetDiskCover(beneath.point));
          localDay = mix(1.0 - toDay, toDay, behind);
          if (hit.jetDepth < 0.0) {
            float rearDepth = depth * focal / cameraDistance;
            gasVisibility = jetTransmission(coneDepth, rearDepth, hit.alpha);
            foot = rearFoot;
            coneDepth = rearDepth;
          }
        }
        float rearDay = localDay;
      #endif
      vec3 beneathDx = vec3(0.0), beneathDy = vec3(0.0);
      vec3 beneathSkyDx = vec3(0.0), beneathSkyDy = vec3(0.0);
      #ifdef HAS_DERIVATIVES
        beneathDx = dFdx(beneath.point);
        beneathDy = dFdy(beneath.point);
        beneathSkyDx = dFdx(beneath.ray);
        beneathSkyDy = dFdy(beneath.ray);
      #endif
      if (throughDisk && beneath.material > 0.5) {
        if (dot(beneathDx, beneathDx) > 0.09) beneathDx = surfaceDifferential(origin, rayDx, beneath.point);
        if (dot(beneathDy, beneathDy) > 0.09) beneathDy = surfaceDifferential(origin, rayDy, beneath.point);
      }
      // Filter the sky once per pixel. The four subrays below resolve surface
      // coverage; they share this already filtered sky radiance. Keeping the
      // star field outside shadeHit also avoids duplicating its shader code
      // at every surface/subray call site on WebGL 1 drivers.
      vec4 skyLight = vec4(0.0);
      bool primarySky = hit.material < -0.5;
      if (u_ink < 0.5) {
        vec3 radiance = minimalSky(primarySky ? hit.ray : beneath.ray,
          primarySky ? skyDx : beneathSkyDx, primarySky ? skyDy : beneathSkyDy);
        vec2 quiet = (v_uv - u_quiet.xy) / max(u_quiet.zw, vec2(0.001));
        float room = u_quiet.z > 0.0 ? mix(0.14, 1.0, smoothstep(0.55, 1.25, length(quiet))) : 1.0;
        room = mix(room, 1.0, u_chapter);
        radiance = (1.0 - exp(-radiance * 1.25)) * room;
        // Already premultiplied: do not square dim starlight by multiplying
        // it by its own opacity for a second time.
        float peak = max(radiance.r, max(radiance.g, radiance.b));
        // Daylight shows the night sky's negative: each star keeps its
        // coverage while its color inverts, a dark point on the paper.
        skyLight = vec4(mix(radiance, peak - radiance, u_day), peak);
        if (primarySky) light = skyLight;
      }
      if (throughDisk) light += shadeHit(beneath, beneathDx, beneathDy, skyLight) * (1.0 - light.a);
      vec3 angular = cross(origin, direction);
      float h2 = dot(angular, angular);
      // Supersample only the critical curve and detected material silhouettes.
      // Eight fixed subpixel rays smooth minimal's thin higher-order silhouettes;
      // the rest of the disk keeps its analytically filtered, distinct strands.
      float edgeAA = smoothstep(5.5, 5.9, h2) * (1.0 - smoothstep(8.1, 8.5, h2));
      edgeAA = max(edgeAA, silhouetteAA * (1.0 - u_ink));
      if (edgeAA > 0.0) {
        vec4 samples = vec4(0.0);
        float sampleCount = mix(8.0, 4.0, u_ink);
        for (int sampleIndex = 0; sampleIndex < 8; sampleIndex++) {
          if (float(sampleIndex) >= sampleCount) break;
          vec2 offset = vec2(-0.375, -0.125);
          if (sampleIndex == 1) offset = vec2(0.125, -0.375);
          if (sampleIndex == 2) offset = vec2(0.375, 0.125);
          if (sampleIndex == 3) offset = vec2(-0.125, 0.375);
          if (u_ink < 0.5) {
            offset = vec2(0.0625, -0.1875);
            if (sampleIndex == 1) offset = vec2(-0.0625, 0.1875);
            if (sampleIndex == 2) offset = vec2(0.3125, 0.0625);
            if (sampleIndex == 3) offset = vec2(-0.1875, -0.3125);
            if (sampleIndex == 4) offset = vec2(-0.3125, 0.3125);
            if (sampleIndex == 5) offset = vec2(-0.4375, -0.0625);
            if (sampleIndex == 6) offset = vec2(0.1875, 0.4375);
            if (sampleIndex == 7) offset = vec2(0.4375, -0.4375);
          }
          vec2 subScreen = screen + screenDx * offset.x + screenDy * offset.y;
          vec3 subRay = normalize(forward * focal + subScreen.x * right + subScreen.y * up);
          RayHit subHit = traceRay(origin, subRay);
          subHit = orientSky(subHit, origin, subRay, right, up, forward, screenRoll);
          vec3 subDx = pointDx, subDy = pointDy;
          vec3 subRayDx = normalize(forward * focal + (subScreen.x + screenDx.x) * right + (subScreen.y + screenDx.y) * up);
          vec3 subRayDy = normalize(forward * focal + (subScreen.x + screenDy.x) * right + (subScreen.y + screenDy.y) * up);
          // A subpixel ray can land on a different lensed image than its
          // centre ray. Reusing that centre's footprint leaves the newly
          // visible strands unfiltered at the shadow and overlap boundaries.
          if (u_ink < 0.5 && subHit.material > 0.5
              && (hit.material < 0.5 || distance(subHit.point, hit.point) > 0.3)) {
            subDx = surfaceDifferential(origin, subRayDx, subHit.point);
            subDy = surfaceDifferential(origin, subRayDy, subHit.point);
          }
          #ifdef THEME_PREVIEW
            // A subpixel near the rim may see only the rear surface.
            localDay = subHit.material == hit.material && subHit.order == hit.order ? firstDay : rearDay;
          #endif
          vec4 subLight = shadeHit(subHit, subDx, subDy, skyLight);
          if (subHit.material > 0.5 && subLight.a < 0.999) {
            RayHit subBeneath = traceLayers(origin, subRay, 1.0, 0.0);
            subBeneath = orientSky(subBeneath, origin, subRay, right, up, forward, screenRoll);
            vec3 subBeneathDx = beneathDx, subBeneathDy = beneathDy;
            if (u_ink < 0.5 && subBeneath.material > 0.5
                && (beneath.material < 0.5 || distance(subBeneath.point, beneath.point) > 0.3)) {
              subBeneathDx = surfaceDifferential(origin, subRayDx, subBeneath.point);
              subBeneathDy = surfaceDifferential(origin, subRayDy, subBeneath.point);
            }
            #ifdef THEME_PREVIEW
              localDay = rearDay;
            #endif
            subLight += shadeHit(subBeneath, subBeneathDx, subBeneathDy, skyLight) * (1.0 - subLight.a);
          }
          samples += subLight;
        }
        light = mix(light, samples / sampleCount, edgeAA);
      }
      #ifdef THEME_PREVIEW
        localDay = mix(rearDay, firstDay, hit.alpha);
      #endif
      #ifdef THEME_PREVIEW
      // The finite-step orbit integrator puts the capture boundary near
      // b = 2.588. Resolve the thin photon ring there, never over the
      // foreground disk. Blur by one pixel's variance, conserving light.
      if (u_ink < 0.5 && h2 > 6.0 && h2 < 7.4 && !(hit.material > 0.5 && hit.order < 0.5)) {
        float pixel = cameraDistance / focal * max(length(screenDx), length(screenDy));
        float width = sqrt(0.006 * 0.006 + pixel * pixel / 12.0);
        float delta = (sqrt(h2) - 2.588) / width;
        float core = exp(-0.5 * delta * delta) * 0.006 / width;
        float ring = core * (0.35 + 0.08 * screen.x) * (1.0 - smoothstep(0.0, 0.7, u_chapter));
        if (u_switch.x == 4.0) {
          float opacity = smoothstep(0.0, 0.5, foot) * gasVisibility * smoothstep(-0.009, 0.006, coneDepth);
          ring *= 1.0 - opacity * (1.0 - smoothstep(0.69, 0.91, phase));
        }
        light.rgb = mix(light.rgb, daylight(vec3(1.0, 0.918, 0.768)), ring);
        light.a += (1.0 - light.a) * ring;
      }
      #endif
      // Fade the virtual illustration into the escaped sky. The jets
      // extend past its bounds, all other transitions retain the crop.
      float sceneFade = 1.0;
      if (u_ink < 0.5 && hit.material > -0.5) {
        sceneFade = mix(1.0 - smoothstep(0.70, 1.0, length((sceneUV - 0.5) * 1.7)), 1.0, u_chapter);
        #ifdef THEME_PREVIEW
          if (u_switch.x == 4.0) {
            light = mix(skyLight, light, sceneFade);
            surface *= sceneFade;
            diskFlash *= sceneFade;
            sceneFade = 1.0;
          }
        #endif
      }
      #ifdef THEME_LENS
        if (u_switch.x > 0.0) {
          vec3 warm = vec3(1.0, 0.84, 0.59);
          float pulse = sin(PI * tSwitch);
          float delta = abs(sqrt(h2) - 2.588) * 0.128;
          float ringWidth = max(0.0023, 0.75 * u_wave.w);
          float rim = exp(-delta / ringWidth);
          float halo = exp(-delta * 48.0);
          float clear = foregroundDisk ? 1.0 - hit.alpha : 1.0;
          float gleam = 0.0;
          vec3 hue = warm;
          if (u_switch.x == 1.0) {
            float focus = smoothstep(0.0, 0.11, tSwitch) * (1.0 - smoothstep(0.22, 0.45, tSwitch));
            float edge = exp(-abs(front) * 44.0) + 0.24 * exp(-abs(front) * 12.0);
            gleam = clear * focus * (1.25 * rim + 0.48 * halo)
              + 0.56 * pulse * edge * smoothstep(0.08, 0.24, tSwitch);
            hue = mix(vec3(0.44, 0.64, 0.88), warm, toDay);
          #ifdef THEME_PREVIEW
          } else if (u_switch.x == 2.0) {
            vec3 q = hit.jetPoint.xyz;
            float h = abs(q.y);
            float along = h - 18.0 * phase;
            float extent = 16.0 * smoothstep(0.0, 0.32, phase);
            float on = smoothstep(0.0, 0.075, phase) * (1.0 - smoothstep(extent, extent + 1.2, h))
              * (1.0 - smoothstep(0.32, 0.66, phase));
            float d2 = hit.jetPoint.w;
            float veil = smoothstep(0.95, 2.30, h);
            float strands = sin(q.x * 36.0 + along * 0.71) * sin(q.x * 21.0 - along * 1.37);
            float core = exp(-24.0 * d2);
            float sheath = veil * exp(-2.9 * d2) * (0.72 + 0.28 * strands);
            // Sparse moving sparks in cylindrical cells around each jet.
            vec2 cell = vec2(24.0 * q.x, 2.75 * along);
            float seed = hash(floor(cell));
            vec2 uv = fract(cell) - 0.5;
            float spark = smoothstep(0.89, 0.98, seed) * exp(-20.0 * uv.x * uv.x - 6.0 * uv.y * uv.y)
              * veil * exp(-2.0 * d2);
            float wall = abs(axis - u_wave.x);
            float flare = exp(-wall * 24.0) * smoothstep(0.33, 0.45, phase) * (1.0 - smoothstep(0.55, 0.92, phase));
            gleam = on * (0.91 * core + 0.55 * sheath + 0.90 * spark)
              + clear * (0.54 * flare + 0.61 * pulse * rim);
            hue = mix(vec3(0.68, 0.80, 1.0), vec3(1.0, 0.96, 0.86), min(1.0, core + spark + flare));
          } else if (u_switch.x == 4.0) {
            // Before launch a pulse travels along the inner disk, narrows
            // around the visible magnetic poles and breaks free at the nozzle.
            float b = sqrt(h2);
            clear = 1.0 - surface;
            float side = sign(screen.y);
            float facing = side * origin.y / cameraDistance;
            float farPole = smoothstep(-0.085, 0.085, -screen.y * origin.y / cameraDistance * 5.0);
            float gather = smoothstep(0.015, 0.115, phase) * (1.0 - smoothstep(0.19, 0.257, phase));
            float pinch = smoothstep(0.139, 0.216, phase) * (1.0 - smoothstep(0.222, 0.28, phase));
            float flash = smoothstep(0.217, 0.242, phase) * (1.0 - smoothstep(0.242, 0.32, phase));
            float focus = theta - 1.51 * (1.0 - charge);
            float arcs = exp(-focus * focus * (10.0 + 43.0 * charge));
            float shell = delta - 0.116 * (1.0 - charge);
            float compression = exp(-abs(shell) * (36.0 + charge * 37.0));
            float falloff = 3.1 + 12.0 * pinch - 1.4 * flash + 1.8 * smoothstep(0.27, 0.36, phase);
            float outlet = exp(-hit.nozzleDistance2 * falloff);
            if (throughDisk) outlet = mix(exp(-beneath.nozzleDistance2 * falloff), outlet, hit.alpha);
            float ignition = (0.40 * smoothstep(0.084, 0.19, phase) + 0.56 * pinch + 1.6 * flash)
              * (1.0 - smoothstep(0.26, 0.356, phase)) * outlet;
            float corona = clear * (gather * ((0.26 + arcs) * rim + (0.12 + 0.5 * arcs) * halo
              + (0.12 + 0.67 * arcs) * compression) + (0.15 * pulse + 0.41 * flash) * rim)
              * (1.0 - smoothstep(-0.009, 0.006, coneDepth)) + ignition;
            float launch = smoothstep(0.225, 0.265, phase);
            // Light continues to scatter around the approaching outlet.
            // Use its disk-clipped distance even outside the column wall.
            float collar = smoothstep(0.0, 0.16, facing) * (1.0 - smoothstep(0.45, 0.65, phase));
            float sourceLight = collar * outlet * launch;
            corona += 0.84 * sourceLight;
            float time = max(0.0, phase - 0.225);
            float tail = 1.0 - smoothstep(0.735, 0.891, phase);
            float plume = jetGlow(coneDepth);
            float plasma = 0.0, heat = 0.0;
            if (plume * launch * tail > 0.0) {
              // The core is visible through the translucent outer rim. Its
              // gas conceals the ring only where the sight line actually
              // traverses a luminous part of the jet.
              float power = launch * tail * gasVisibility * foot;
              float opaque = power * smoothstep(-0.002, 0.009, coneDepth)
                * (1.0 - smoothstep(2.87, 4.3, b));
              // Keep one continuous background under the near jet where
              // captured rays switch to higher-order disk and sky images.
              light = mix(light, vec4(vec3(localDay), 1.0), opaque);
              RayHit flowHit = hit;
              if (throughDisk && beneath.jetPoint.w < hit.jetPoint.w) flowHit = beneath;
              vec3 q = flowHit.jetPoint.xyz;
              float outletRadius = jetOutlet(facing);
              float axial = max(abs(q.y) - outletRadius, 0.0);
              float reach = max(0.0, u_jet.y - outletRadius);
              float arrival = 1.0 - smoothstep(reach - 0.54, reach + 0.68, axial);
              float head = exp(-3.2 * (axial - reach) * (axial - reach));

              // The spine outruns its two intertwined filaments. Advect the
              // bright knots along the field while the pitch evolves slowly.
              float resolved = 1.0 - collar * (1.0 - smoothstep(-0.24, 0.84, axial));
              float width = max(0.02, u_jet.z) + 0.035 * axial;
              float x = dot(q, right) / width;
              float along = axial - 21.5 * time;
              float twist = 2.26 * axial - 12.2 * time + 1.35 * side;
              float bend = pigmentNoise(vec2(0.43 * along, 7.2 * side)) - 0.5;
              float offset = x - 0.10 * bend - 0.048 * sin(twist);
              float spine = exp(-48.0 * offset * offset);
              float ridge = offset - 0.39 * sin(twist + 0.55 * bend);
              float opposite = offset + 0.49 * sin(twist * 0.71 + 0.42);
              float coils = exp(-142.0 * ridge * ridge) * (0.58 + 0.35 * cos(twist))
                + exp(-98.0 * opposite * opposite) * (0.50 - 0.36 * cos(twist * 0.71 + 0.42));
              float knot = pigmentNoise(vec2(side * 7.3, 1.17 * along));
              float surge = pigmentNoise(vec2(4.2 * offset, 0.84 * (axial - 16.5 * time) + side * 5.1));
              float beam = spine * (0.32 + 1.03 * knot) + coils * (0.31 + 0.76 * surge) + 0.52 * head;
              // Individual strands resolve as the gas leaves its bright,
              // optically thick origin. Avoid one common visible end cap.
              beam *= resolved;
              float jet = exp(-flowHit.jetPoint.w * 0.80 - 0.88 * x * x) * arrival
                * (1.0 - smoothstep(0.55, 0.80, phase));

              // Use the same delayed opening as the 3D wall. Wide streams
              // travel at the local sheath velocity, fine fibers ride them.
              vec4 volume = mix(hit.jetVolume, beneath.jetVolume, 1.0 - hit.alpha);
              vec3 center = volume.xyz / max(0.001, volume.w);
              float column = 1.0 - exp(-1.65 * volume.w);
              // Close to the critical curve a ray can wind behind the
              // source. Keep the direct stream separate from its echo.
              float blend = u_jet.x * column * smoothstep(2.78, 4.20, b);
              vec3 field = mix(q, center, blend);
              float delay = jetLag(abs(field.y));
              float localSin = (u_wave.x - delay * u_wave.y) * inversesqrt(1.0 + delay * delay);
              float radius = max(0.02, max(u_jet.z, length(field) * localSin));
              if (u_jet.x < 0.5) radius = max(0.02, (abs(q.y) * u_wave.x + straightOffset()) / max(0.001, u_wave.y));
              float strand = dot(field, right) / radius;
              float depth = mix(axial, max(0.0, length(center) - jetCore), 0.49 * blend);
              float speed = mix(16.0, 8.5, smoothstep(0.13, 0.98, abs(strand)));
              float advect = depth - speed * time;
              float eddy = pigmentNoise(vec2(3.2 * strand, advect * 0.41 + side * 7.7)) - 0.5;
              float warp = strand + eddy * 0.063 + 0.014 * sin(1.9 * advect + 0.63 * depth + side * 1.2);
              float fiber = pigmentNoise(vec2(15.0 * warp, advect * 0.64 + side * 5.1));
              float wisps = pigmentNoise(vec2(34.0 * warp + eddy, advect * 0.98));
              float structure = mix(0.25, 0.24 * eddy + 0.97 * fiber * fiber + 0.74 * wisps * wisps,
                0.52 + 0.48 * resolved);
              float edge = coneDepth + u_jet.x * (0.013 * eddy + 0.007 * (fiber - 0.5));
              float curtain = exp(-abs(edge) / (0.016 + 0.016 * smoothstep(0.41, 0.70, phase)));
              float veil = smoothstep(-0.010, 0.008, edge);
              float limb = exp(-abs(coneDepth) / 0.005);
              float wave = phase - 0.461 - 0.019 * depth;
              float pressure = exp(-wave * wave * 340.0);
              float shellLight = (0.32 + 0.56 * pressure) * curtain + 0.41 * limb;
              float echoH = abs(flowHit.echoPoint.y);
              float echo = u_jet.x * exp(-1.8 * flowHit.echoPoint.w - 5.4 * abs(b - 2.588))
                * smoothstep(1.97, 2.65, echoH) * (1.0 - smoothstep(reach + jetCore, reach + 3.1, echoH));
              float density = jet * (0.86 + 0.58 * beam) + echo * 0.39
                + shellLight + (0.69 * veil + 0.28 * column) * (0.20 + 0.52 * structure);
              heat = smoothstep(0.09, 1.24, jet * beam + 0.69 * structure + 0.33 * shellLight + 0.32 * head
                + 0.86 * sourceLight * exp(-1.4 * x * x));
              float launchCore = 1.0 - smoothstep(0.50, 0.64, phase);
              float emission = 1.0 - exp(-1.7 * density);
              // Dark sky can show through the thin gold sheath. Keep the
              // luminous filaments clearly visible as fresh paper arrives.
              emission *= mix(0.16 + 0.84 * max(heat, max(curtain, launchCore)), 1.0, toDay);
              plasma = power * plume * polarWeight * (1.0 - 0.17 * farPole) * emission;
            }
            if (hit.material > 0.5 && tail > 0.0) {
              float rDisk = length(hit.point.xz);
              float frontR = 3.0 + 7.5 * (1.0 - charge);
              float inward = exp(-1.57 * (rDisk - frontR) * (rDisk - frontR)) * gather;
              float flashR = rDisk - 3.0 - (phase - 0.224) * 33.0;
              float outward = exp(-0.89 * flashR * flashR) * launch;
              float lane = mix(light.r, light.a - light.r, 1.0 - toDay);
              float catchLight = (0.63 * inward + 0.46 * outward + 0.26 * buildup + 0.16 * launch * tail)
                * (0.11 + 1.1 * lane) * (0.34 + 0.66 * exp(-axis * axis * 3.2));
              corona += catchLight * surface * (1.0 - smoothstep(0.5, 0.73, phase));
            }
            // Lock colour to the original sky even when reversing playback.
            // Night launches pale blue. Day launches gold against the night
            // that the moving cone is already revealing behind the streams.
            vec3 cool = mix(vec3(0.40, 0.70, 0.97), vec3(0.97, 0.995, 1.0), heat);
            vec3 gold = mix(vec3(0.97, 0.78, 0.47), vec3(1.0, 0.98, 0.90), heat);
            vec3 gas = mix(gold, cool, toDay);
            vec3 accent = mix(vec3(0.91, 0.62, 0.21), vec3(0.39, 0.73, 1.0), toDay);
            accent = mix(accent, mix(vec3(1.0, 0.92, 0.70), vec3(0.95, 1.0, 1.0), toDay),
              clamp(0.35 * clear * rim * (1.0 - jetCover) + 0.72 * ignition + diskFlash + 0.58 * sourceLight, 0.0, 1.0));
            float bright = 0.32 * diskFlash + corona;
            hue = mix(accent, gas, plasma / max(0.0001, bright + plasma));
            gleam = 1.0 - (1.0 - plasma) * exp(-bright);
          } else {
            // A moving bead, grazing rays and a warm corona cling to the
            // critical curve. The disk continues to pass in front of it.
            float turn = (0.68 - 2.0 * smoothstep(0.0, 0.91, tSwitch)) * PI;
            float facing = dot(screen / max(0.0001, radial), vec2(cos(turn), sin(turn)));
            float bead = exp(190.0 * (facing - 1.0));
            float arc = exp(5.2 * (facing - 1.0));
            float rays = 0.86 + 0.09 * sin(atan(screen.y, screen.x) * 73.0 + tSwitch * 3.0)
              + 0.05 * cos(atan(screen.y, screen.x) * 51.0);
            float strength = smoothstep(0.0, 0.18, tSwitch) * (1.0 - smoothstep(0.64, 1.0, tSwitch));
            gleam = clear * strength * (1.6 * rim + 0.34 * halo
              + rays * (0.72 * arc + 0.15) * exp(-delta * 26.0)
              + bead * (1.2 * exp(-delta * 72.0) + 0.54 * exp(-delta * 14.0)));
            hue = mix(vec3(1.0, 0.73, 0.39), vec3(1.0, 0.98, 0.92), max(bead, rim));
          #endif
          }
          light = mix(light, vec4(hue, 1.0), clamp(gleam, 0.0, 1.0));
          // Keep the afterimage attached to the traced disk. Its fine
          // structure and lensed sky return as the iris readjusts.
          if (u_afterimage > 0.0) {
            float persistence = u_afterimage * u_chapter;
            if (hit.material > 0.5) {
              vec3 rimColor = mix(vec3(0.92,0.62,0.35),vec3(1.0,0.965,0.84),toDay);
              vec3 radiant = mix(light.rgb, light.a - light.rgb, toDay);
              vec3 trace = min(vec3(light.a), (radiant * 1.7 + vec3(.08 * light.a)) * rimColor);
              light.rgb = mix(light.rgb, mix(trace, light.a * rimColor, toDay), .92 * persistence);
            } else if (primarySky) {
              light *= 1.0 - .9 * persistence;
            }
          }
        }
      #endif
      #ifdef THEME_PREVIEW
        if (u_switch.x == 4.0) {
          // A single view ray lights the two star layers, jet, disk and
          // paper. Keep the catalogue's subpixel coverage, changing its
          // ink only where that ray has passed through the jet.
          float day = localDay;
          float alpha = texture2D(u_catalogue, v_uv).a;
          float gain = mix(1.0, 0.8, day) / mix(0.8, 1.0, toDay);
          vec3 paper = mix(vec3(8.0,11.0,16.0), vec3(238.0,240.0,242.0), day);
          vec3 tint = mix(vec3(20.0,35.0,46.0), vec3(198.0,209.0,218.0), day);
          float vignette = length((v_uv - vec2(0.70,0.42)) / vec2(0.99,0.82));
          paper = mix(paper, tint, 0.086 * max(0.0, 1.0 - vignette / 0.48));
          vec3 star = mix(vec3(193.0,204.0,223.0), vec3(62.0,51.0,32.0), day);
          vec3 base = mix(paper, star, min(1.0, alpha * gain)) / 255.0;
          // Opaque frame. Store night emission coverage in the spare alpha
          // channel for bloom; the white sky itself must never glow.
          gl_FragColor = vec4(light.rgb + (1.0 - light.a) * base, light.a * (1.0 - day));
          return;
        }
      #endif
      // Internal targets contain premultiplied light. The final pass converts
      // to straight alpha exactly once for the transparent WebGL canvas.
      gl_FragColor = mix(skyLight, light, sceneFade);
    }
  `;

  const bloomSource = `
    precision highp float;
    varying vec2 v_uv;
    uniform sampler2D u_scene;
    uniform vec2 u_texel;
    #ifdef BEAM
      uniform sampler2D u_beamMask;
    #endif
    void main() {
      vec3 light = vec3(0.0);
      float weights = 0.0;
      // Low-pass both axes BEFORE reducing the bloom resolution. A sparse
      // row of samples would turn the fine filaments into false light bands.
      for (int i = -4; i <= 4; i++) {
        float x = float(i);
        float w = exp(-x * x / 8.0);
        for (int j = -1; j <= 1; j++) {
          vec4 sampleLight = texture2D(u_scene, v_uv + vec2(x, float(j)) * u_texel);
          float peak = max(sampleLight.r, max(sampleLight.g, sampleLight.b));
          // Escaped sky stores alpha = peak radiance, while foreground
          // coverage exceeds its emitted light. Use that excess only here,
          // leaving the scene's premultiplied coverage entirely untouched.
          float foreground = smoothstep(0.001, 0.008, sampleLight.a - peak);
          // Saturated opaque disk strands can have almost no excess. Keep
          // their bloom: the normalized RGB8 sky, including ambient light,
          // stays below 0.74 after its 1.25-exposure tone map.
          foreground = max(foreground, smoothstep(0.78, 0.94, sampleLight.a));
          #ifdef BEAM
            // Only the night side glows: the day page inside the beam is ink.
            foreground *= 1.0 - texture2D(u_beamMask, v_uv + vec2(x, float(j)) * u_texel).r;
          #endif
          light += max(sampleLight.rgb - 0.22, 0.0) * foreground * w;
          weights += w;
        }
      }
      gl_FragColor = vec4(light / weights, 1.0);
    }
  `;

  const compositeSource = `
    precision highp float;
    varying vec2 v_uv;
    uniform sampler2D u_scene;
    uniform sampler2D u_bloom;
    uniform sampler2D u_splatter;
    uniform float u_hasSplatter;
    uniform vec2 u_texel;
    uniform vec4 u_crop;
    uniform float u_ink;
    uniform float u_chapter;
    uniform float u_entranceGlow;
    uniform float u_day;
    #ifdef THEME_PREVIEW
      uniform float u_opaqueJet;
    #endif
    #ifdef BEAM
      // Red: where the beam is seen. Green: its plain outline, which the page
      // around this canvas is clipped to. See beamSource below.
      uniform sampler2D u_beamMask;
      // The page's own background in each theme, and a flash over the beam.
      uniform vec3 u_beamNight;
      uniform vec3 u_beamPaper;
      uniform vec4 u_beamFlash;
      // Over the daylight inside the beam, dimming and cooling it.
      uniform vec4 u_beamTint;
      float beamDay = 0.0;
      #define u_day beamDay
    #endif
    void main() {
      #ifdef BEAM
        vec4 beam = texture2D(u_beamMask, v_uv);
        beamDay = beam.r;
      #endif
      vec4 scene = texture2D(u_scene, v_uv);
      if (u_ink > 0.5) {
        if (u_hasSplatter > 0.5) {
          vec4 splatter = texture2D(u_splatter, v_uv);
          scene += splatter * (1.0 - scene.a);
        }
        vec2 sceneUV = u_crop.xy + v_uv * u_crop.zw;
        vec2 border = min(sceneUV, 1.0 - sceneUV);
        float fade = smoothstep(0.0, 0.035, min(border.x, border.y));
        fade = mix(fade, 1.0, u_chapter);
        float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        gl_FragColor = vec4(scene.rgb * (0.94 + grain * 0.12) / max(scene.a, 0.001), scene.a * fade);
        return;
      }
      vec3 glow = vec3(0.0);
      float weights = 0.0;
      for (int i = -6; i <= 6; i++) {
        float y = float(i);
        float w = exp(-y * y / 16.0);
        glow += texture2D(u_bloom, v_uv + vec2(0.0, y * u_texel.y * 2.0)).rgb * w;
        weights += w;
      }
      vec2 sceneUV = u_crop.xy + v_uv * u_crop.zw;
      float fade = 1.0 - smoothstep(0.70, 1.0, length((sceneUV - 0.5) * 1.7));
      fade = mix(fade, 1.0, u_chapter);
      // Chapters keep the hero's glow: a distant disk gains no extra haze.
      // Glow is emitted light; the inked daylight disk has none.
      glow = glow / weights * 0.23 * fade * (1.0 - u_day);
      // The entrance accent only amplifies light extracted from the disk.
      // The scene, star field and camera keep their ordinary chapter values.
      glow *= 1.0 + 0.30 * u_entranceGlow;
      vec3 color = 1.0 - (1.0 - scene.rgb) * exp(-glow * 1.2);
      float alpha = max(scene.a, max(color.r, max(color.g, color.b)));
      #ifdef THEME_PREVIEW
        alpha = max(alpha, u_opaqueJet);
      #endif
      #ifdef BEAM
        // The page behind this canvas shows day inside the beam's plain
        // outline and night outside it. Where the scene disagrees (the disk
        // in front of the beam, the beam bent round the hole) the canvas
        // paints the page's background of its own theme over the page's.
        float differs = abs(beam.r - beam.g);
        color += mix(u_beamNight, u_beamPaper, beam.r) * (1.0 - alpha) * differs;
        alpha += (1.0 - alpha) * differs;
        float tint = u_beamTint.a * beam.r;
        color = mix(color, u_beamTint.rgb, tint);
        alpha = mix(alpha, 1.0, tint);
        float flash = u_beamFlash.a * beam.r;
        color = mix(color, u_beamFlash.rgb, flash);
        alpha = mix(alpha, 1.0, flash);
      #endif
      // Straight-alpha output; the light remains luminous over the star field.
      gl_FragColor = vec4(color / max(alpha, 0.001), alpha);
    }
  `;

  // The day/night switch's beam (js/theme-jets.js), as the scene sees it: a
  // slightly conical column along the spin axis with a rounded end each way.
  // Red is where the beam is seen along the scene's own bent light, and only
  // where the disk does not stand in front of it. Green is its plain outline
  // along straight sight lines: the shape the rest of the page is clipped to.
  const beamSource = `
    precision highp float;
    varying vec2 v_uv;
    uniform vec2 u_resolution;
    uniform vec4 u_crop;
    uniform vec2 u_pointer;
    uniform float u_chapter;
    // Radius where it crosses the disk, half length, taper per Rs of height,
    // and each rounded end's length as a share of that end's radius.
    uniform vec4 u_beam;
    // The radius of the dark ball round the hole that both jets rise out of.
    uniform float u_beamBall;
    // How deep the beam's frayed edge eats into it, in Rs, and the time in
    // seconds that the fraying flows outward with.
    uniform vec2 u_beamFray;
    // While the plain outline is traced, the ball is left out: the page's own
    // clip is the bare column.
    float ballRadius = 0.0;
    // Likewise the fraying: the page's clip is the smooth column.
    float fray = 0.0;
    // A pixel's width per Rs of distance, then the distances from the hole,
    // in Rs, between which the beam's shape eases from bent to straight sight.
    uniform vec3 u_beamView;
    #ifdef ORBIT
      // The debug page's camera: inclination from the spin axis, azimuth and
      // screen roll in radians, then distance in Rs.
      uniform vec4 u_orbit;
    #endif
    #define PI 3.14159265359
    vec3 acceleration(vec3 p, float h2) {
      float r2 = dot(p, p);
      return -1.5 * h2 * p / (r2 * r2 * sqrt(r2));
    }
    // How far inside the column a point lies, in Rs; negative outside it.
    float beamColumn(vec3 p) {
      float radius = u_beam.x * max(0.0, 1.0 + u_beam.z * clamp(p.y, -u_beam.y, u_beam.y));
      float over = abs(p.y) - u_beam.y;
      if (over > 0.0) {
        float cap = max(radius * u_beam.w, 0.0001);
        if (over >= cap) return cap - over - length(p.xz);
        radius *= sqrt(1.0 - over * over / (cap * cap));
      }
      return radius - length(p.xz);
    }
    // Value noise in 3D, from 0 to 1.
    float frayHash(vec3 p) {
      p = fract(p * 0.3183099 + 0.1) * 17.0;
      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
    }
    float frayNoise(vec3 p) {
      vec3 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(frayHash(i), frayHash(i + vec3(1.0, 0.0, 0.0)), f.x),
          mix(frayHash(i + vec3(0.0, 1.0, 0.0)), frayHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
        mix(mix(frayHash(i + vec3(0.0, 0.0, 1.0)), frayHash(i + vec3(1.0, 0.0, 1.0)), f.x),
          mix(frayHash(i + vec3(0.0, 1.0, 1.0)), frayHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
    }
    // How far inside the beam a point lies: inside the column and outside
    // the ball, so that each jet starts on the ball's face.
    float beamDepth(vec3 p) {
      return min(beamColumn(p), length(p) - ballRadius);
    }
    // Near its surface the beam's edge frays: noise drawn out along the axis
    // eats into it in strands that flow outward along each jet, about 3 Rs
    // a second. It never reaches past the smooth surface. Each jet's foot,
    // on the ball's face, is seen at a glancing angle where a small dent
    // draws out into a long spike, so it frays a third as much.
    float beamFrayed(vec3 p, float depth) {
      if (fray <= 0.0 || depth < -fray || depth > 2.0 * fray) return depth;
      float onBall = smoothstep(0.0, fray, beamColumn(p) - (length(p) - ballRadius));
      vec3 q = vec3(p.x * 2.6, p.y * 0.9 - u_beamFray.y * 2.7 * sign(p.y), p.z * 2.6);
      return depth - fray * (1.0 - 0.7 * onBall) * (0.62 * frayNoise(q) + 0.38 * frayNoise(q * vec3(2.7, 2.3, 2.7) + 7.1));
    }
    // A candidate point along a chord: kept if it lies deeper in the beam.
    void beamTry(vec3 a, vec3 d, float t, inout float deepest, inout float best) {
      float depth = beamDepth(a + d * t);
      if (depth > deepest) {
        deepest = depth;
        best = t;
      }
    }
    // The deepest the chord a + d t reaches into the beam for t in [from, to].
    // On the cone that point is where radius² - distance² peaks, a quadratic;
    // it is sought only where the chord lies within the beam's height, or a
    // peak beyond either end would hide the chord's real way through.
    float beamDeepest(vec3 a, vec3 d, float from, float to) {
      float r2 = u_beam.x * u_beam.x, k = u_beam.z;
      float top = u_beam.y + u_beam.x * max(0.0, 1.0 + k * u_beam.y) * u_beam.w;
      float low = from, high = to;
      if (abs(d.y) > 0.000001) {
        float enter = (-top - a.y) / d.y, leave = (top - a.y) / d.y;
        low = max(from, min(enter, leave));
        high = min(to, max(enter, leave));
      }
      // The fraying is taken once, at the deepest point found.
      float deepest = beamDepth(a + d * from), best = from;
      beamTry(a, d, to, deepest, best);
      if (low > high) return beamFrayed(a + d * best, deepest);
      float bend = dot(d.xz, d.xz) - r2 * k * k * d.y * d.y;
      float slope = dot(a.xz, d.xz) - r2 * k * (1.0 + k * a.y) * d.y;
      beamTry(a, d, bend > 0.000001 ? clamp(-slope / bend, low, high) : low, deepest, best);
      beamTry(a, d, low, deepest, best);
      beamTry(a, d, high, deepest, best);
      // Where the chord leaves the ball the column may already have it, and
      // the deepest point lies just past that face: look a few spans out
      // from each crossing of the ball, so the jet's foot is not left to
      // wherever the steps happen to land.
      if (ballRadius > 0.0) {
        float span = dot(d, d), along = dot(a, d);
        float reach = along * along - span * (dot(a, a) - ballRadius * ballRadius);
        if (reach > 0.0 && span > 0.000001) {
          float root = sqrt(reach);
          float enter = (-along - root) / span, leave = (-along + root) / span;
          float unit = 0.02 / sqrt(span);
          for (int k = 0; k < 4; k++) {
            float past = unit * exp2(float(k) * 1.5);
            if (enter - past >= low && enter - past <= high) beamTry(a, d, enter - past, deepest, best);
            if (leave + past >= low && leave + past <= high) beamTry(a, d, leave + past, deepest, best);
          }
        }
      }
      return beamFrayed(a + d * best, deepest);
    }
    // An edge one pixel wide instead of a hard step.
    float beamCover(float depth, float pixel) {
      return clamp(depth / max(pixel, 0.00001) + 0.5, 0.0, 1.0);
    }
    // How much of the beam a ray sees before the hole takes it, the disk
    // stands in front of it, or it leaves; the same steps as the scene's
    // traceLayers, so the disk stands where the scene draws it.
    float beamSeen(vec3 origin, vec3 direction, float straight) {
      float seen = 0.0, clear = 1.0, travelled = 0.0;
      vec3 p = origin, v = direction;
      vec3 angular = cross(p, v);
      float h2 = dot(angular, angular);
      vec3 a = acceleration(p, h2);
      for (int i = 0; i < 180; i++) {
        float r = length(p);
        if (r < 1.015 || r > 42.0 || clear < 0.004) break;
        float dt = clamp(r * 0.095, 0.055, 1.8);
        vec3 next = p + v * dt + 0.5 * a * dt * dt;
        vec3 nextA = acceleration(next, h2);
        vec3 nextV = v + 0.5 * (a + nextA) * dt;
        float stride = length(next - p);
        vec3 from = mix(p, origin + direction * travelled, straight);
        vec3 to = mix(next, origin + direction * (travelled + stride), straight);
        float pixel = u_beamView.x * (travelled + 0.5 * stride);
        // The step that falls into the hole ends where it crosses the horizon:
        // the beam's root goes into the hole along that sphere, not along
        // wherever the step happened to land past it.
        float into = 1.0;
        if (dot(next, next) < 1.030225) {
          vec3 chord = next - p;
          float along = dot(p, chord), span = dot(chord, chord);
          float reach = max(along * along - span * (dot(p, p) - 1.030225), 0.0);
          into = clamp((-along - sqrt(reach)) / max(span, 0.000001), 0.0, 1.0);
        }
        // The disk is opaque: beyond a crossing the beam is hidden.
        float split = 1.0, shade = 0.0;
        if (p.y * next.y < 0.0 && p.y / (p.y - next.y) < into) {
          split = p.y / (p.y - next.y);
          float radius = length(mix(p, next, split).xz);
          shade = smoothstep(3.0, 3.05, radius) * (1.0 - smoothstep(9.8, 11.0, radius));
        }
        if (split < 1.0) {
          seen = max(seen, clear * beamCover(beamDeepest(from, to - from, 0.0, split), pixel));
          clear *= 1.0 - shade;
          seen = max(seen, clear * beamCover(beamDeepest(from, to - from, split, into), pixel));
        } else if (into < 1.0) {
          seen = max(seen, clear * beamCover(beamDeepest(from, to - from, 0.0, into), pixel));
        } else {
          // Close to the hole one step bends sharply, and a single chord
          // would cut its corner. Test the step's own arc through its middle.
          vec3 middle = mix(p + v * (0.5 * dt) + a * (0.125 * dt * dt), origin + direction * (travelled + 0.5 * stride), straight);
          seen = max(seen, clear * beamCover(max(beamDeepest(from, middle - from, 0.0, 1.0),
            beamDeepest(middle, to - middle, 0.0, 1.0)), pixel));
        }
        if (into < 1.0) break;
        travelled += stride;
        p = next;
        v = nextV;
        a = nextA;
      }
      return seen;
    }
    void main() {
      // The scene's own camera: keep in step with sceneSource's main().
      float aspect = u_resolution.x / u_resolution.y;
      vec2 sceneUV = u_crop.xy + v_uv * u_crop.zw;
      vec2 cameraPointer = u_pointer * (1.0 - u_chapter);
      vec2 screenOrigin = mix(vec2(0.50), u_crop.xy + u_crop.zw * 0.5, u_chapter);
      vec2 screen = (sceneUV - screenOrigin) * vec2(aspect, 1.0) * 2.0;
      screen -= cameraPointer * vec2(0.012, 0.009);
      float screenRoll = (18.0 * (1.0 - u_chapter) + cameraPointer.x * 1.4) * PI / 180.0;
      screen = mat2(cos(screenRoll), -sin(screenRoll), sin(screenRoll), cos(screenRoll)) * screen;
      float diskInclination = (81.0 + cameraPointer.y * 3.8) * PI / 180.0;
      float cameraDistance = 31.784430;
      float azimuth = cameraPointer.x * 0.10;
      vec3 origin = cameraDistance * vec3(sin(azimuth) * sin(diskInclination),
        cos(diskInclination), cos(azimuth) * sin(diskInclination));
      vec3 forward = normalize(-origin);
      vec3 right = normalize(cross(forward, vec3(0.0, 1.0, 0.0)));
      vec3 up = cross(right, forward);
      float focal = 4.05 * mix(1.0, 0.34, u_chapter);
      #ifdef ORBIT
        // The debug page's own camera (debug/black-hole.html) instead: it
        // orbits the hole at u_orbit's inclination from the spin axis, azimuth,
        // screen roll and distance, looking at the hole from the screen's centre.
        screen = (sceneUV - 0.5) * vec2(aspect, 1.0) * 2.0;
        screenRoll = u_orbit.z;
        screen = mat2(cos(screenRoll), -sin(screenRoll), sin(screenRoll), cos(screenRoll)) * screen;
        cameraDistance = u_orbit.w;
        origin = cameraDistance * vec3(sin(u_orbit.y) * sin(u_orbit.x), cos(u_orbit.x), cos(u_orbit.y) * sin(u_orbit.x));
        forward = normalize(-origin);
        right = normalize(cross(forward, vec3(0.0, 1.0, 0.0)));
        up = cross(right, forward);
      #endif
      vec3 direction = normalize(forward * focal + screen.x * right + screen.y * up);

      ballRadius = -1000.0;
      float plain = beamCover(beamDeepest(origin, direction * 96.0, 0.0, 1.0), u_beamView.x * cameraDistance);
      ballRadius = u_beamBall;
      fray = u_beamFray.x;
      // Far from the hole light barely bends, yet the little it does would
      // set this edge a few pixels off the page's. The beam is tested along
      // a path that eases to the straight one there, so both edges meet.
      float straight = smoothstep(u_beamView.y, u_beamView.z, length(screen) * cameraDistance / focal);
      // Near the shadow's edge light winds round the hole and neighbouring
      // pixels see far-apart parts of the beam: average four rays there, as
      // the scene does along its critical curve; elsewhere the pixel's own.
      // One call site keeps the compiled shader small.
      vec3 angular = cross(origin, direction);
      float h2 = dot(angular, angular);
      bool winding = h2 > 4.0 && h2 < 12.0;
      float pixelStep = u_beamView.x * focal;
      float total = 0.0;
      for (int i = 0; i < 5; i++) {
        if (i == 0 && winding) continue;
        if (i > 0 && !winding) break;
        vec2 offset = vec2(0.0);
        if (i == 1) offset = vec2(-0.375, -0.125);
        if (i == 2) offset = vec2(0.125, -0.375);
        if (i == 3) offset = vec2(0.375, 0.125);
        if (i == 4) offset = vec2(-0.125, 0.375);
        vec2 sub = screen + offset * pixelStep;
        total += beamSeen(origin, normalize(forward * focal + sub.x * right + sub.y * up), straight);
      }
      float seen = winding ? total * 0.25 : total;
      #ifdef ORBIT
        // The debug page has no page behind the canvas clipped to the beam:
        // the canvas paints the day page's paper wherever the beam is seen.
        plain = 0.0;
      #endif
      gl_FragColor = vec4(seen, plain, 0.0, 1.0);
    }
  `;

  class BlackHole {
    constructor(canvas, { style = 'minimal', orbit = false, lens = false, preview = false } = {}) {
      this.canvas = canvas;
      this.preview = preview;
      this.lens = lens;
      // The debug page (debug/black-hole.html) orbits its own camera; the
      // site's pages never compile it in.
      this.orbit = orbit ? { inclination: 81 * Math.PI / 180, azimuth: 0, roll: 18 * Math.PI / 180, distance: 31.78443 } : null;
      this.chapter = 0;
      this.pitch = 0;
      this.day = 0;
      this.intro = 0;
      this.introLayout = null;
      this.setStyle(style);
      const options = { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'low-power' };
      this.gl = canvas.getContext('webgl2', options) || canvas.getContext('webgl', options);
      this.webgl2 = typeof this.gl?.fenceSync === 'function';
      this.ready = false;
      this.lost = false;
      this.quality = 1;
      this.frameInterval = 1000 / 30;
      this.adaptAfter = 0;
      this.headroomSince = null;
      this.frameTimes = [];
      this.lastSample = 0;
      this.resources = [];
      this.generation = 0;
      this.disposed = false;
      this.compileWait = null;
      this.gpuQuery = null;
      this.gpuSync = null;
      this.gpuPendingSince = this.gpuWaitMs = 0;
      this.gpuFrameStartedAt = 0;
      this.gpuLastPollAt = 0;
      this.gpuTimingValid = false;
      this.gpuTimes = [];
      this.gpuUpperTimes = [];
      this.unavailable = !this.gl;
      this.initialization = Promise.resolve(false);
      if (!this.gl) return;
      this.trackInitialization(this.initialize(), 'Using the static black-hole illustration.');
      this.handleContextLost = event => {
        if (this.disposed) return;
        event.preventDefault();
        this.ready = false;
        this.lost = true;
        this.cancelCompileWait();
        this.gpuQuery = null;
        this.gpuSync = null;
        canvas.parentElement.classList.remove('is-ready');
      };
      this.handleContextRestored = () => {
        if (this.disposed) return;
        this.resources = [];
        this.lost = false;
        this.trackInitialization(this.initialize(), 'The static illustration remains available.');
      };
      canvas.addEventListener('webglcontextlost', this.handleContextLost);
      canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    }

    trackInitialization(pending, message) {
      const generation = this.generation;
      const current = () => !this.disposed && !this.lost && generation === this.generation;
      this.initialization = pending.then(() => current() && this.ready, error => {
        if (current()) console.warn(message, error);
        return false;
      });
    }

    static shaderSource(gl, type, source) {
      if (typeof gl.fenceSync === 'function') {
        const fragment = type === gl.FRAGMENT_SHADER;
        const converted = source
          .replace(/^\s*#(?:version|extension)[^\n]*$/gm, '')
          .replace(/\battribute\b/g, 'in')
          .replace(/\bvarying\b/g, fragment ? 'in' : 'out')
          .replace(/\btexture2DGradEXT\b/g, 'textureGrad')
          .replace(/\btexture2DLodEXT\b/g, 'textureLod')
          .replace(/\btexture2D\b/g, 'texture')
          .replace(/\bgl_FragColor\b/g, 'fragmentColor');
        return '#version 300 es\n#define HAS_DERIVATIVES\n#define HAS_TEXTURE_LOD\n'
          + (fragment ? 'out highp vec4 fragmentColor;\n' : '') + converted;
      }
      if (type !== gl.FRAGMENT_SHADER) return source;
      const derivatives = gl.getExtension('OES_standard_derivatives');
      const lod = gl.getExtension('EXT_shader_texture_lod');
      return (derivatives ? '#extension GL_OES_standard_derivatives : enable\n#define HAS_DERIVATIVES\n' : '')
        + (lod ? '#extension GL_EXT_shader_texture_lod : enable\n#define HAS_TEXTURE_LOD\n' : '') + source;
    }

    shader(type, source) {
      const gl = this.gl;
      const shader = gl.createShader(type);
      gl.shaderSource(shader, BlackHole.shaderSource(gl, type, source));
      gl.compileShader(shader);
      // Querying COMPILE_STATUS here synchronously waits for the driver.
      // Validate the linked program after the non-blocking completion poll.
      return shader;
    }

    program(fragment, vertices = vertexSource) {
      const gl = this.gl;
      const vertex = this.shader(gl.VERTEX_SHADER, vertices);
      const pixel = this.shader(gl.FRAGMENT_SHADER, fragment);
      const program = gl.createProgram();
      gl.attachShader(program, vertex);
      gl.attachShader(program, pixel);
      gl.linkProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(pixel);
      this.resources.push({ type: 'program', value: program });
      return { value: program, position: -1, uniforms: {} };
    }

    async finishPrograms(programs, generation) {
      const gl = this.gl;
      const parallel = gl.getExtension('KHR_parallel_shader_compile');
      if (parallel) {
        while (!this.disposed && !this.lost && generation === this.generation
          && programs.some(program => !gl.getProgramParameter(program.value, parallel.COMPLETION_STATUS_KHR))) {
          await new Promise(resolve => {
            const timer = setTimeout(() => { this.compileWait = null; resolve(); }, 32);
            this.compileWait = { timer, resolve };
          });
        }
      }
      if (this.disposed || this.lost || generation !== this.generation) return false;
      for (const program of programs) {
        if (!gl.getProgramParameter(program.value, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program.value));
        const count = gl.getProgramParameter(program.value, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < count; i++) {
          const info = gl.getActiveUniform(program.value, i);
          program.uniforms[info.name] = gl.getUniformLocation(program.value, info.name);
        }
        program.position = gl.getAttribLocation(program.value, 'a_position');
      }
      return true;
    }

    target() {
      const gl = this.gl;
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const buffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      this.resources.push({ type: 'texture', value: texture }, { type: 'framebuffer', value: buffer });
      return { texture, buffer };
    }

    async initialize() {
      if (this.disposed) return;
      const gl = this.gl;
      this.unavailable = false;
      this.cancelCompileWait();
      this.ready = false;
      this.initialized = false;
      this.inkTexture = this.inkLightTexture = null;
      this.inkSplatter = null;
      this.particleSky = null;
      this.scene = this.bloom = this.composite = null;
      this.sceneTarget = this.bloomTarget = null;
      this.beamPrograms = this.beamBuild = this.beam = null;
      this.generation++;
      this.themePrograms = new Map();
      this.themeBuild = Promise.resolve();
      this.styleRequest = 0;
      this.inkLoaded = false;
      this.inkLoading = false;
      this.inkPromise = null;
      // WebGL 2 uses a completion fence, without asking the driver to gather
      // elapsed-time/timestamp queries for every rendered frame.
      const timerQuery = this.webgl2 ? null : gl.getExtension('EXT_disjoint_timer_query');
      this.timerQuery = timerQuery?.createQueryEXT ? timerQuery : null;
      this.gpuQuery = null;
      this.gpuSync = null;
      this.gpuPendingSince = this.gpuWaitMs = 0;
      this.gpuLastPollAt = 0;
      this.resetTiming();
      this.resizePending = false;
      this.maxTexture = 0;
      // A fixed-width approximation cannot safely filter the lensed filaments.
      // Older devices without derivatives use the matching rendered fallback.
      if (!this.webgl2 && !gl.getExtension('OES_standard_derivatives')) {
        this.unavailable = true;
        return;
      }
      const generation = this.generation;
      if (!await this.prepareTheme(this.style, generation)
          || this.disposed || this.lost || generation !== this.generation) return;
      this.triangle = gl.createBuffer();
      this.resources.push({ type: 'buffer', value: this.triangle });
      gl.bindBuffer(gl.ARRAY_BUFFER, this.triangle);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      this.sceneTarget = this.target();
      this.bloomTarget = this.target();
      for (const name of ['inkTexture', 'inkLightTexture', ...(this.preview ? ['catalogueTexture'] : [])]) {
        this[name] = gl.createTexture();
        this.resources.push({ type: 'texture', value: this[name] });
        gl.bindTexture(gl.TEXTURE_2D, this[name]);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([8, 8, 8, 255]));
      }
      this.initialized = true;
      await this.activateStyle();
    }

    prepareTheme(style, generation) {
      const cached = this.themePrograms.get(style);
      if (cached) return cached;
      // A compile-time constant lets the driver discard the other theme's
      // ray/material paths. A uniform kept both enormous paths live, causing
      // multi-second cold compilation before the first frame could be drawn.
      // Serialize lazy builds so rapid theme changes never overlap the one
      // cancellable KHR_parallel_shader_compile completion poll.
      const prepared = this.themeBuild.catch(() => {}).then(async () => {
        if (this.disposed || this.lost || generation !== this.generation) return null;
        const specialize = source => (this.orbit ? '#define ORBIT\n' : '') + source.replace('uniform float u_ink;',
          `const float u_ink = ${style === 'ink' ? '1.0' : '0.0'};`);
        const preview = this.preview && style === 'minimal' ? '#define THEME_PREVIEW\n' : '';
        const theme = {
          scene: this.program((this.lens && style === 'minimal' ? '#define THEME_LENS\n' : '')
            + preview + specialize(sceneSource)),
          composite: this.program(preview + specialize(compositeSource)),
          bloom: null,
          particleSky: null,
        };
        const programs = [theme.scene, theme.composite];
        if (style !== 'ink') {
          theme.bloom = this.program(bloomSource);
          theme.particleSky = new window.ParticleSky(this, { orbit: true });
          programs.push(theme.bloom, theme.particleSky.program);
        }
        return await this.finishPrograms(programs, generation) ? theme : null;
      });
      this.themePrograms.set(style, prepared);
      this.themeBuild = prepared;
      return prepared;
    }

    // The day/night switch draws its beam inside the scene (see beamSource).
    // Its programs are variants of the minimal theme's, compiled apart from
    // them on request, so an ordinary frame never pays for the beam.
    prepareBeam() {
      if (this.beamBuild) return this.beamBuild;
      if (!this.initialized || this.disposed || this.lost || this.style === 'ink') return Promise.resolve(false);
      const generation = this.generation;
      const orbit = this.orbit ? '#define ORBIT\n' : '';
      const variant = source => `#define BEAM\n${orbit}${source.replace('uniform float u_ink;', 'const float u_ink = 0.0;')}`;
      const build = this.themeBuild.catch(() => {}).then(async () => {
        if (this.disposed || this.lost || generation !== this.generation) return false;
        const programs = {
          mask: this.program(orbit + beamSource),
          scene: this.program(variant(sceneSource)),
          bloom: this.program(variant(bloomSource)),
          composite: this.program(variant(compositeSource)),
        };
        if (!await this.finishPrograms(Object.values(programs), generation)) return false;
        programs.target = this.target();
        this.beamPrograms = programs;
        return true;
      }).catch(error => {
        console.warn('The day/night beam keeps its flat form.', error);
        return false;
      });
      this.beamBuild = build;
      // Lazy theme builds wait their turn behind this one, as behind each other.
      this.themeBuild = build.then(() => null);
      return build;
    }

    // The beam for the next frames, in Rs: its radius where it crosses the
    // disk, half length, taper per Rs of height and rounded-end share; where
    // its shape eases from bent to straight sight; how deep its edge frays;
    // the page's background in each theme, a flash and a tint over the beam,
    // as colors from 0 to 1. Null ends it.
    setBeam(shape) {
      const number = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
      this.beam = shape ? {
        radius: Math.max(0, number(shape.radius, 0)),
        length: Math.max(0, number(shape.length, 0)),
        taper: number(shape.taper, 0),
        cap: Math.max(0, number(shape.cap, 0)),
        ball: Math.max(0, number(shape.ball, 0)),
        fray: Math.max(0, number(shape.fray, 0)),
        zone: [number(shape.zone?.[0], 5), number(shape.zone?.[1], 8.5)],
        night: [0, 1, 2].map(i => number(shape.night?.[i], 0)),
        paper: [0, 1, 2].map(i => number(shape.paper?.[i], 1)),
        flash: [0, 1, 2, 3].map(i => number(shape.flash?.[i], i < 3 ? 1 : 0)),
        tint: [0, 1, 2, 3].map(i => number(shape.tint?.[i], 0)),
      } : null;
      return Boolean(this.beam && this.beamPrograms && this.style !== 'ink');
    }

    // The debug page's camera, for a renderer built with { orbit: true }:
    // inclination from the spin axis, azimuth and screen roll in radians,
    // and distance in Rs.
    setOrbit(view) {
      if (!this.orbit) return;
      for (const key of ['inclination', 'azimuth', 'roll', 'distance']) {
        if (Number.isFinite(Number(view?.[key]))) this.orbit[key] = Number(view[key]);
      }
    }

    async activateStyle() {
      this.resetTiming();
      const style = this.style, generation = this.generation;
      const request = ++this.styleRequest;
      this.ready = false;
      this.canvas.parentElement.classList.remove('is-ready');
      const current = () => !this.disposed && !this.lost
        && generation === this.generation && request === this.styleRequest && style === this.style;
      const theme = await this.prepareTheme(style, generation);
      if (!theme || !current()) return;
      if (style === 'ink' && !await this.loadInk()) return;
      if (!current()) return;
      this.scene = theme.scene;
      this.composite = theme.composite;
      this.bloom = theme.bloom;
      this.particleSky = theme.particleSky;
      // The atlas uses the actual requested viewport. Allocate its geometry
      // only on first minimal activation, never for an ink-only visit.
      this.ready = true;
      this.resize();
      this.ready = false;
      if (this.particleSky && !this.particleSky.target) this.particleSky.initialize();
      this.ready = true;
      this.onRestore?.();
    }

    loadInk() {
      if (this.inkLoaded) return Promise.resolve(true);
      if (this.inkPromise) return this.inkPromise;
      if (!this.inkTexture || (!this.webgl2 && !this.gl.getExtension('EXT_shader_texture_lod'))) return Promise.resolve(false);
      this.inkLoading = true;
      const generation = this.generation;
      const readImage = name => new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`Ink ${name} unavailable.`));
        image.src = `./assets/black-hole-ink-${name}.png?v=20261015-ink-light`;
      });
      this.inkPromise = Promise.all([readImage('material'), readImage('light')]).then(images => {
        if (this.disposed || this.lost || generation !== this.generation) return false;
        const gl = this.gl;
        try {
          // Brush detail and fixed illumination have the same periodic chart.
          gl.activeTexture(gl.TEXTURE0);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          // The grazing disk is highly anisotropic. Isotropic mipmaps would
          // erase the thin radial brush fibres along with angular aliasing.
          const anisotropy = gl.getExtension('EXT_texture_filter_anisotropic');
          for (const [index, texture] of [this.inkTexture, this.inkLightTexture].entries()) {
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, images[index]);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
              Math.min(8, gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
          }
          const uploadError = gl.getError();
          if (uploadError !== gl.NO_ERROR) throw new Error(`Ink texture upload failed (${uploadError}).`);
          if (window.InkSplatter) this.inkSplatter = new window.InkSplatter(gl);
          this.inkLoaded = true;
          this.inkLoading = false;
          return true;
        } catch (error) {
          this.inkLoading = false;
          console.warn('Using the ink illustration fallback.', error);
          return false;
        } finally {
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        }
      }).catch(error => {
        if (this.disposed || this.lost || generation !== this.generation) return false;
        this.inkLoading = false;
        console.warn('Using the ink illustration fallback.', error);
        return false;
      }).finally(() => {
        if (generation === this.generation) this.inkPromise = null;
      });
      return this.inkPromise;
    }

    resize() {
      if (!this.ready || this.disposed || this.lost) return;
      const gl = this.gl;
      const figure = this.canvas.parentElement;
      const rect = figure.getBoundingClientRect();
      const stage = figure.closest('.hero-stage');
      const heroElement = stage || figure.closest('.hero');
      const hero = heroElement.getBoundingClientRect();
      const fullSky = Boolean(stage) || this.style !== 'ink';
      const left = fullSky ? hero.left : Math.max(rect.left, hero.left);
      const top = fullSky ? hero.top : Math.max(rect.top, hero.top);
      const visibleWidth = fullSky ? hero.width : Math.max(1, Math.min(rect.right, hero.right) - left);
      const visibleHeight = fullSky ? hero.height : Math.max(1, Math.min(rect.bottom, hero.bottom) - top);
      const offsetX = left - rect.left;
      const offsetY = top - rect.top;
      this.sceneWidth = rect.width;
      this.sceneHeight = rect.height;
      this.crop = [offsetX / rect.width, 1 - (offsetY + visibleHeight) / rect.height, visibleWidth / rect.width, visibleHeight / rect.height];
      const heading = heroElement.querySelector('.hero-heading')?.getBoundingClientRect();
      this.quiet = heading ? [
        (heading.left + heading.width * 0.5 - left) / visibleWidth,
        1 - (heading.top + heading.height * 0.45 - top) / visibleHeight,
        (heading.width * 0.65 + 30) / visibleWidth,
        (heading.height * 0.65 + 30) / visibleHeight,
      ] : [0, 0, 0, 0];
      // A fixed stage holds both themes through chapter transitions. Negative
      // crop coordinates extend the canvas without moving the virtual camera.
      // Older hero-only layouts retain their original ink clipping.
      Object.assign(this.canvas.style, {
        left: `${offsetX}px`, top: `${offsetY}px`,
        width: `${visibleWidth}px`, height: `${visibleHeight}px`,
      });
      // Cover native 1080p/1440p and useful high-DPI detail. The completion
      // fence bounds queued work; measured load reduces pixel cost first.
      const maxTexture = this.maxTexture ||= gl.getParameter(gl.MAX_TEXTURE_SIZE);
      const pixelBudget = this.webgl2 ? 3700000 : this.timerQuery ? 1800000 : 900000;
      const scale = Math.min(devicePixelRatio || 1, this.webgl2 ? 2 : 1.5,
        (this.webgl2 ? 3200 : 2400) / visibleWidth,
        maxTexture / visibleWidth, maxTexture / visibleHeight,
        Math.sqrt(pixelBudget / (visibleWidth * visibleHeight)));
      // The canvas keeps this display resolution; measured load only resizes
      // the offscreen targets, which the composite pass scales up. Resizing
      // a canvas waits for the GPU process, stalling the page whenever
      // quality adapts while it composites the chapter animation.
      this.nextCanvasWidth = Math.max(2, Math.round(visibleWidth * scale));
      this.nextCanvasHeight = Math.max(2, Math.round(visibleHeight * scale));
      this.nextWidth = Math.max(2, Math.round(visibleWidth * scale * this.quality));
      this.nextHeight = Math.max(2, Math.round(visibleHeight * scale * this.quality));
      this.resizePending = this.width !== this.nextWidth || this.height !== this.nextHeight
        || this.canvas.width !== this.nextCanvasWidth || this.canvas.height !== this.nextCanvasHeight
        || !this.sceneTarget.width;
    }

    allocateTargets() {
      if (!this.resizePending) return;
      const gl = this.gl;
      this.width = this.nextWidth;
      this.height = this.nextHeight;
      // Changing canvas dimensions clears the displayed buffer. Do it only
      // inside render(), directly before drawing its replacement in this task.
      if (this.canvas.width !== this.nextCanvasWidth) this.canvas.width = this.nextCanvasWidth;
      if (this.canvas.height !== this.nextCanvasHeight) this.canvas.height = this.nextCanvasHeight;
      for (const [target, divisor] of [[this.sceneTarget, 1], [this.bloomTarget, 2]]) {
        target.width = Math.max(2, Math.round(this.width / divisor));
        target.height = Math.max(2, Math.round(this.height / divisor));
        gl.bindTexture(gl.TEXTURE_2D, target.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, target.width, target.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        // Completeness depends only on the attachment format, which never
        // changes. The query waits for the GPU, so check the first allocation.
        if (target.verified) continue;
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          this.ready = false;
          this.initialized = false;
          this.canvas.parentElement.classList.remove('is-ready');
          return;
        }
        target.verified = true;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.inkSplatter?.resize(this.width, this.height);
      this.resizePending = false;
    }

    use(program, target) {
      const gl = this.gl;
      gl.useProgram(program.value);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.triangle);
      gl.enableVertexAttribArray(program.position);
      gl.vertexAttribPointer(program.position, 2, gl.FLOAT, false, 0, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target?.buffer || null);
      gl.viewport(0, 0, target?.width || this.canvas.width, target?.height || this.canvas.height);
    }

    texture(program, name, texture, index) {
      const gl = this.gl;
      // Skip samplers removed by specialization; some drivers retain them.
      if (program.uniforms[name] == null) return;
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(program.uniforms[name], index);
    }

    render(time, x, y, chapter = this.chapter, entranceGlow = 0, transition = null, catalogue = null) {
      this.chapter = Math.max(0, Math.min(1, Number(chapter) || 0));
      this.pointer = [Number(x) || 0, Number(y) || 0];
      entranceGlow = Math.max(0, Math.min(1, Number(entranceGlow) || 0));
      if (!this.ready || this.lost || this.disposed) return false;
      // Completion-capable contexts keep at most one frame in flight. Poll
      // without waiting; preserve the last presented frame while GPU is busy.
      if (!this.gpuAvailable()) return false;
      const frameStartedAt = performance.now();
      this.allocateTargets();
      if (!this.ready) return false;
      const gl = this.gl;
      if (this.timerQuery) {
        this.gpuQuery = this.timerQuery.createQueryEXT();
        this.timerQuery.beginQueryEXT(this.timerQuery.TIME_ELAPSED_EXT, this.gpuQuery);
        this.gpuTimingValid = true;
      }
      if (this.style !== 'ink') this.particleSky.render(time, x * (1 - this.chapter), y * (1 - this.chapter), 0, this.pitch);
      // The page entrance frames another part of the same virtual figure.
      const crop = this.viewCrop();
      // While the day/night beam is up, its mask is drawn first and the
      // beam's variants of the three passes take each pixel's theme from it.
      const beam = this.beam && this.beamPrograms && this.style !== 'ink' ? this.beam : null;
      const orbit = this.orbit && [this.orbit.inclination, this.orbit.azimuth, this.orbit.roll, this.orbit.distance];
      const scene = beam ? this.beamPrograms.scene : this.scene;
      const bloom = beam ? this.beamPrograms.bloom : this.bloom;
      const composite = beam ? this.beamPrograms.composite : this.composite;
      if (beam) {
        const { mask, target } = this.beamPrograms;
        if (target.width !== this.width || target.height !== this.height) {
          target.width = this.width;
          target.height = this.height;
          gl.bindTexture(gl.TEXTURE_2D, target.texture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, target.width, target.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
        this.use(mask, target);
        gl.uniform2f(mask.uniforms.u_resolution, this.sceneWidth, this.sceneHeight);
        gl.uniform4fv(mask.uniforms.u_crop, crop);
        gl.uniform2f(mask.uniforms.u_pointer, x, y);
        gl.uniform1f(mask.uniforms.u_chapter, this.chapter);
        gl.uniform4f(mask.uniforms.u_beam, beam.radius, beam.length, beam.taper, beam.cap);
        gl.uniform1f(mask.uniforms.u_beamBall, beam.ball);
        gl.uniform2f(mask.uniforms.u_beamFray, beam.fray, (Number(time) || 0) % 1000);
        if (orbit) gl.uniform4fv(mask.uniforms.u_orbit, orbit);
        // One target pixel, per Rs of distance from the camera.
        const focal = 4.05 * (1 - 0.66 * this.chapter);
        gl.uniform3f(mask.uniforms.u_beamView, 2 * crop[3] / (this.height * focal), beam.zone[0], beam.zone[1]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      this.use(scene, this.sceneTarget);
      gl.uniform2f(scene.uniforms.u_resolution, this.sceneWidth, this.sceneHeight);
      gl.uniform4fv(scene.uniforms.u_crop, crop);
      gl.uniform2f(scene.uniforms.u_pointer, x, y);
      gl.uniform4fv(scene.uniforms.u_quiet, this.quiet);
      gl.uniform1f(scene.uniforms.u_time, time);
      gl.uniform1f(scene.uniforms.u_chapter, this.chapter);
      gl.uniform1f(scene.uniforms.u_pitch, this.pitch);
      if (orbit) gl.uniform4fv(scene.uniforms.u_orbit, orbit);
      const jets = transition?.kind === 'jets';
      if (scene.uniforms.u_catalogue != null) {
        this.texture(scene, 'u_catalogue', this.catalogueTexture, 4);
        if (jets && catalogue) {
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, catalogue);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        }
      }
      if (scene.uniforms.u_switch != null) {
        gl.uniform1f(scene.uniforms.u_afterimage, transition?.afterimage || 0);
        const mode = { lens: 1, column: 2, eclipse: 3, jets: 4 }[transition?.kind] || 0;
        gl.uniform4f(scene.uniforms.u_switch, mode, transition?.progress || 0,
          Number(Boolean(transition?.opening)), transition?.day ?? this.day);
        if (mode === 4) {
          gl.uniform4f(scene.uniforms.u_wave, Math.sin(transition.physical), Math.cos(transition.physical), transition.lag, 2 * crop[3] / this.height);
          gl.uniform4f(scene.uniforms.u_jet, Number(transition.bending), transition.reach, transition.nozzle, transition.physical);
        } else if (mode) {
          const { radius, width, pull, scale } = transition;
          gl.uniform4f(scene.uniforms.u_wave, radius / scale, width / scale, (transition.shift ?? pull) / scale, 2 * crop[3] / this.height);
        }
      } else if (!beam) gl.uniform1f(scene.uniforms.u_day, this.day);
      // ANGLE can retain samplers from an unreachable theme branch. Bind all
      // reflected samplers explicitly so none keeps unit 0's previous scene
      // attachment, which would form a feedback loop on the next draw.
      this.texture(scene, 'u_inkAtlas', this.inkTexture, 0);
      this.texture(scene, 'u_inkLight', this.inkLightTexture, 1);
      this.texture(scene, 'u_starSky', this.particleSky?.target.texture || this.inkTexture, 2);
      if (beam) this.texture(scene, 'u_beamMask', this.beamPrograms.target.texture, 3);
      if (this.particleSky) gl.uniform1f(scene.uniforms.u_starInset, this.particleSky.inset);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Fade the disk's bloom with the moving front in both directions.
      // A full daylight frame inks the disk instead of lighting it: no glow.
      const daylight = transition?.day ?? this.day;
      if (this.style !== 'ink' && (daylight < 1 || beam)) {
        this.use(bloom, this.bloomTarget);
        this.texture(bloom, 'u_scene', this.sceneTarget.texture, 0);
        if (beam) this.texture(bloom, 'u_beamMask', this.beamPrograms.target.texture, 1);
        gl.uniform2f(bloom.uniforms.u_texel, 1 / this.width, 1 / this.height);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      const splatter = this.style === 'ink' ? this.inkSplatter?.render({
        time, x, y, chapter: this.chapter, width: this.width, height: this.height,
        sceneWidth: this.sceneWidth, sceneHeight: this.sceneHeight,
        crop, sceneTexture: this.sceneTarget.texture,
      }) : null;
      this.use(composite, null);
      this.texture(composite, 'u_scene', this.sceneTarget.texture, 0);
      this.texture(composite, 'u_bloom', this.bloomTarget.texture, 1);
      this.texture(composite, 'u_splatter', splatter?.texture || this.inkTexture, 2);
      gl.uniform1f(composite.uniforms.u_hasSplatter, splatter ? 1 : 0);
      gl.uniform2f(composite.uniforms.u_texel, 1 / this.width, 1 / this.height);
      gl.uniform4fv(composite.uniforms.u_crop, crop);
      gl.uniform1f(composite.uniforms.u_chapter, this.chapter);
      gl.uniform1f(composite.uniforms.u_entranceGlow, entranceGlow);
      if (composite.uniforms.u_opaqueJet != null) gl.uniform1f(composite.uniforms.u_opaqueJet, Number(jets));
      if (beam) {
        this.texture(composite, 'u_beamMask', this.beamPrograms.target.texture, 3);
        gl.uniform3fv(composite.uniforms.u_beamNight, beam.night);
        gl.uniform3fv(composite.uniforms.u_beamPaper, beam.paper);
        gl.uniform4fv(composite.uniforms.u_beamFlash, beam.flash);
        gl.uniform4fv(composite.uniforms.u_beamTint, beam.tint);
      } else gl.uniform1f(composite.uniforms.u_day, daylight);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (this.gpuQuery) this.timerQuery.endQueryEXT(this.timerQuery.TIME_ELAPSED_EXT);
      if (this.webgl2) {
        this.gpuSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (!this.gpuSync) return this.gpuFailed();
        this.gpuPendingSince = performance.now();
        this.gpuFrameStartedAt = frameStartedAt;
        this.gpuLastPollAt = this.gpuPendingSince;
        this.gpuTimingValid = true;
        this.gpuWaitMs = 0;
        // Submit the fence without waiting. Completion is polled on a later
        // animation tick, with a zero timeout, before another frame is queued.
        gl.flush();
      }
      this.canvas.parentElement.classList.add('is-ready');
      return true;
    }

    gpuAvailable() {
      if (this.webgl2) {
        if (!this.gpuSync) return true;
        const gl = this.gl;
        const now = performance.now();
        // A suspended tab or a very delayed callback cannot establish a
        // useful completion bound. Keep the fence, discard only its timing.
        if (now - this.gpuLastPollAt > 250) this.resetTiming();
        this.gpuLastPollAt = now;
        const status = gl.clientWaitSync(this.gpuSync, 0, 0);
        const completedAt = performance.now();
        if (status === gl.TIMEOUT_EXPIRED) {
          this.gpuWaitMs = Math.max(this.gpuWaitMs, now - this.gpuPendingSince);
          return false;
        }
        gl.deleteSync(this.gpuSync);
        this.gpuSync = null;
        if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED) return this.gpuFailed();
        if (this.gpuTimingValid) this.recordGpuCost(this.gpuWaitMs, completedAt - this.gpuFrameStartedAt);
        return true;
      }
      if (!this.gpuQuery) return true;
      const ext = this.timerQuery;
      // A GPU clock reset invalidates outstanding timings; an invalid query
      // need not become available, so discard it before polling completion.
      if (this.gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        ext.deleteQueryEXT(this.gpuQuery);
        this.gpuQuery = null;
        this.gpuTimes = [];
        this.gpuUpperTimes = [];
        this.headroomSince = null;
        return true;
      }
      if (!ext.getQueryObjectEXT(this.gpuQuery, ext.QUERY_RESULT_AVAILABLE_EXT)) return false;
      const milliseconds = ext.getQueryObjectEXT(this.gpuQuery, ext.QUERY_RESULT_EXT) / 1000000;
      if (this.gpuTimingValid) this.recordGpuCost(milliseconds);
      ext.deleteQueryEXT(this.gpuQuery);
      this.gpuQuery = null;
      return true;
    }

    gpuFailed() {
      this.ready = this.initialized = false;
      this.canvas.parentElement.classList.remove('is-ready');
      return false;
    }

    pollGpu() {
      if (!this.ready || this.lost || this.disposed) return false;
      return this.gpuAvailable();
    }

    getFrameInterval(cameraMoving = false) {
      // Only interactive camera motion requests 60 fps. Keep idle load low,
      // honour adaptive slowdowns, and never boost an unbounded legacy queue.
      return cameraMoving && (this.webgl2 || this.timerQuery) && this.frameInterval <= 1000 / 30
        ? 1000 / 60 : this.frameInterval;
    }

    recordGpuCost(lower, upper = lower) {
      this.gpuTimes.push(lower);
      this.gpuUpperTimes.push(upper);
      if (this.gpuTimes.length >= 8) {
        const median = values => {
          const sorted = values.sort((a, b) => a - b);
          return (sorted[3] + sorted[4]) * 0.5;
        };
        // Incomplete polls prove a lower bound; completion proves an upper
        // bound. Never interpret a first completed poll as zero-cost work.
        const cost = median(this.gpuTimes), ceiling = median(this.gpuUpperTimes);
        this.gpuTimes = [];
        this.gpuUpperTimes = [];
        const now = performance.now();
        const measured = this.webgl2 || Boolean(this.timerQuery);
        if (cost > this.frameInterval * 0.8) {
          this.headroomSince = null;
          if (now < this.adaptAfter) return;
          if (measured && this.quality > 0.6) {
            // Pixel work scales with area. Respond to sustained GPU pressure
            // before sacrificing motion, with bounded steps and a quality floor.
            const ratio = Math.sqrt(((1000 / 30) * 0.8) / cost);
            this.quality = Math.max(0.6, this.quality * Math.max(0.75, Math.min(0.9, ratio)));
            this.resize();
          }
          else if (this.frameInterval < 49) this.frameInterval = 50;
          else if (this.frameInterval < 66) this.frameInterval = 1000 / 15;
          else if (!measured && this.quality > 0.7) {
            this.quality = Math.max(0.7, this.quality * 0.9);
            this.resize();
          }
          this.adaptAfter = now + (measured ? 750 : 2000);
          return;
        }
        // Restore motion before detail on measured contexts. Every recovery
        // still needs sustained upper-bound headroom and a separate threshold.
        const nextQuality = Math.min(1, this.quality + 0.05);
        const nextInterval = this.frameInterval > 50 ? 50 : 1000 / 30;
        const predicted = ceiling * (nextQuality / this.quality) ** 2;
        const recoverCadence = measured && this.frameInterval > nextInterval;
        const canRecover = recoverCadence ? ceiling <= nextInterval * 0.65 : this.quality < 1
          ? predicted <= this.frameInterval * 0.65
          : this.frameInterval > nextInterval && ceiling <= nextInterval * 0.65;
        if (!canRecover || now < this.adaptAfter) { this.headroomSince = null; return; }
        if (this.headroomSince === null) this.headroomSince = now;
        if (now - this.headroomSince < 5000) return;
        if (recoverCadence) this.frameInterval = nextInterval;
        else if (this.quality < 1) { this.quality = nextQuality; this.resize(); }
        else this.frameInterval = nextInterval;
        this.adaptAfter = now + 2000;
        this.headroomSince = null;
      }
    }

    sampleFrame(timestamp) {
      if (this.webgl2 || this.timerQuery) return;
      if (this.lastSample) this.frameTimes.push(timestamp - this.lastSample);
      this.lastSample = timestamp;
      if (this.frameTimes.length < 45) return;
      const average = this.frameTimes.reduce((sum, ms) => sum + ms, 0) / this.frameTimes.length;
      this.frameTimes = [];
      if (average > this.frameInterval * 1.6) {
        // Without a completion/timing facility, on-time JS submissions do
        // not prove GPU headroom. Use slow cadence only for conservative load
        // reduction, not automatic upscaling on this legacy fallback.
        for (let i = 0; i < 8; i++) this.recordGpuCost(average, Infinity);
      }
    }

    cancelCompileWait() {
      if (!this.compileWait) return;
      clearTimeout(this.compileWait.timer);
      this.compileWait.resolve();
      this.compileWait = null;
    }

    dispose({ releaseGpu = true } = {}) {
      if (this.disposed) return;
      this.disposed = true;
      this.ready = this.initialized = false;
      this.generation++;
      this.onRestore = null;
      this.cancelCompileWait();
      this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
      this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
      const gl = this.gl;
      // A discarded page leaves GPU cleanup to the browser. Even deleting
      // handles can enter a busy driver and delay closing the tab.
      if (releaseGpu && gl && !this.lost) {
        if (this.gpuSync) gl.deleteSync(this.gpuSync);
        if (this.gpuQuery) this.timerQuery.deleteQueryEXT(this.gpuQuery);
        this.inkSplatter?.dispose();
        const remove = { program: 'deleteProgram', texture: 'deleteTexture', framebuffer: 'deleteFramebuffer', buffer: 'deleteBuffer' };
        for (const { type, value } of this.resources) gl[remove[type]](value);
        // Explicit disposal still avoids finish/readback/forced context loss.
      }
      this.resources = [];
      this.gpuQuery = this.gpuSync = this.inkSplatter = null;
      this.particleSky = null;
      this.themePrograms?.clear();
    }

    resetTiming() {
      this.lastSample = 0;
      this.frameTimes = [];
      this.gpuTimes = [];
      this.gpuUpperTimes = [];
      this.headroomSince = null;
      this.gpuTimingValid = false;
    }
    setDay(value) {
      this.day = Math.max(0, Math.min(1, Number(value) || 0));
    }

    // The page entrance (js/intro.js) opens on empty sky and pulls back until
    // the hole sits in its hero composition: 1 is that starting sky, 0 the
    // composition itself.
    setIntro(amount) {
      this.intro = Math.max(0, Math.min(1, Number(amount) || 0));
    }

    // The article catalog tilts the view up by this many radians: the sky
    // turns down and the hole slides down with it, unstretched, out through
    // the bottom of the stage. The camera mirrors below (introView,
    // jetCamera) assume an untilted view.
    setPitch(radians) {
      this.pitch = Number(radians) || 0;
    }

    // The entrance magnifies the view about one fixed point of the stage, so
    // the shader keeps its own projection and draws the disk natively sharp
    // at every magnification. The point lies beyond the stage's top-left
    // corner, where the heading sits, on the line from that corner through
    // the hole, far enough that the whole disk has left the stage at the
    // starting magnification; the hole then enters from the opposite side.
    // Stage coordinates here have y upward.
    introAnchor() {
      const [left, bottom, width, height] = this.crop;
      const key = [left, bottom, width, height, this.sceneWidth, this.sceneHeight, this.style].join();
      if (this.introLayout?.key === key) return this.introLayout;
      const zoom = 1.8;
      const stageWidth = width * this.sceneWidth, stageHeight = height * this.sceneHeight;
      const ink = this.style === 'ink' ? 1 : 0;
      const aspect = this.sceneWidth / this.sceneHeight;
      // The hole, where the shader's shifted screen coordinates reach zero.
      const holeX = (0.5 + 0.06 * ink / (2 * aspect) - left) / width * stageWidth;
      const holeY = (0.5 - 0.01 * ink / 2 - bottom) / height * stageHeight;
      let dx = holeX, dy = holeY - stageHeight;
      const length = Math.hypot(dx, dy);
      if (length < 1) { dx = 0.8; dy = -0.6; }
      else { dx /= length; dy /= length; }
      // The disk and its lensed arcs fit an ellipse along the 18° screen roll.
      const major = 0.75 * this.sceneHeight * zoom, minor = 0.36 * this.sceneHeight * zoom;
      const cos = Math.cos(18 * Math.PI / 180), sin = Math.sin(18 * Math.PI / 180);
      const margin = 0.03 * Math.min(stageWidth, stageHeight);
      // The stage in the ellipse's own frame, where the ellipse is a unit
      // circle: clear once that parallelogram lies wholly outside the circle.
      const clear = distance => {
        const centreX = holeX + dx * distance, centreY = holeY + dy * distance;
        const corners = [[-margin, -margin], [stageWidth + margin, -margin],
          [stageWidth + margin, stageHeight + margin], [-margin, stageHeight + margin]].map(([x, y]) => [
          ((x - centreX) * cos + (y - centreY) * sin) / major,
          ((y - centreY) * cos - (x - centreX) * sin) / minor,
        ]);
        let inside = true, nearest = Infinity;
        for (let i = 0; i < 4; i++) {
          const [ax, ay] = corners[i], [bx, by] = corners[(i + 1) % 4];
          const ex = bx - ax, ey = by - ay;
          if (ey * ax - ex * ay < 0) inside = false;
          const t = Math.max(0, Math.min(1, -(ax * ex + ay * ey) / (ex * ex + ey * ey)));
          nearest = Math.min(nearest, Math.hypot(ax + ex * t, ay + ey * t));
        }
        return !inside && nearest > 1;
      };
      const limit = 12 * Math.max(stageWidth, stageHeight);
      let near = 0, far = 0.25 * Math.max(stageWidth, stageHeight);
      while (!clear(far) && far < limit) { near = far; far *= 1.5; }
      for (let i = 0; i < 14; i++) {
        const middle = (near + far) / 2;
        if (clear(middle)) far = middle; else near = middle;
      }
      // Magnifying by `zoom` about the anchor moves the hole `far` pixels.
      const reach = far / (zoom - 1);
      this.introLayout = {
        key, zoom,
        u: (holeX - dx * reach) / stageWidth,
        v: (holeY - dy * reach) / stageHeight,
      };
      return this.introLayout;
    }

    // The part of the virtual figure the canvas shows: its laid-out crop,
    // magnified about the entrance anchor while the entrance plays.
    viewCrop() {
      if (!(this.intro > 0) || !this.crop || !this.sceneWidth) return this.crop;
      const { u, v, zoom } = this.introAnchor();
      const scale = zoom ** this.intro;
      const [left, bottom, width, height] = this.crop;
      return [left + u * width * (1 - 1 / scale), bottom + v * height * (1 - 1 / scale), width / scale, height / scale];
    }

    // For the entrance's own layers: the fixed page point of that
    // magnification and how far the scene is magnified at `amount`.
    introView(amount = this.intro) {
      if (!this.ready || !this.crop || !this.sceneWidth) return null;
      const rect = this.canvas.getBoundingClientRect();
      const { u, v, zoom } = this.introAnchor();
      return {
        x: rect.left + u * rect.width,
        y: rect.top + (1 - v) * rect.height,
        zoom: zoom ** Math.max(0, Math.min(1, Number(amount) || 0)),
      };
    }

    // The scene camera, for the day/night switch to draw a column along the
    // spin axis: where the hole sits on the page, the camera's orbit, roll
    // and focal length, and page pixels per screen unit. This mirrors the
    // scene shader, where the hole lies at the point the shifted screen
    // coordinates reach zero.
    jetCamera(pointer = this.pointer) {
      if (!this.ready || !this.crop || !this.sceneWidth) return null;
      const rect = this.canvas.getBoundingClientRect();
      const chapter = this.chapter;
      const [x, y] = (pointer || [0, 0]).map(value => value * (1 - chapter));
      const ink = this.style === 'ink' ? 1 : 0;
      const [left, bottom, width, height] = this.viewCrop();
      const aspect = this.sceneWidth / this.sceneHeight;
      const sceneX = this.orbit ? 0.5 : 0.5 + (left + width / 2 - 0.5) * chapter + (0.06 * ink * (1 - chapter) + 0.012 * x) / (2 * aspect);
      const sceneY = this.orbit ? 0.5 : 0.5 + (bottom + height / 2 - 0.5) * chapter + (0.009 * y - 0.01 * ink * (1 - chapter)) / 2;
      const degree = Math.PI / 180;
      return {
        x: rect.left + (sceneX - left) / width * rect.width,
        y: rect.top + (1 - (sceneY - bottom) / height) * rect.height,
        roll: this.orbit?.roll ?? (18 * (1 - chapter) + x * 1.4) * degree,
        inclination: this.orbit?.inclination ?? ((ink ? 83 : 81) + y * 3.8) * degree,
        azimuth: this.orbit?.azimuth ?? x * 0.1 * (1 - ink),
        distance: this.orbit?.distance ?? 31.78443,
        focal: (ink ? 3.7 : 4.05) * (1 - 0.66 * chapter),
        // Page pixels per screen unit; the entrance magnifies them.
        scale: this.sceneHeight / 2 * (this.crop[3] / height),
      };
    }
    setStyle(style) {
      const next = style === 'ink' ? 'ink' : 'minimal';
      if (next === this.style && this.ready) return;
      this.style = next;
      if (!this.initialized || this.lost || this.disposed) return;
      this.trackInitialization(this.activateStyle(), 'Using the requested black-hole illustration.');
    }
  }
  window.BlackHole = BlackHole;
})();
