// Pool engine constants. Units: 10 units = 1 inch (playfield 100" x 50").
// PURE module: no DOM, no Node APIs, no globals.

export const TABLE_W = 1000;
export const TABLE_H = 500;

export const BALL_R = 11.25;
export const BALL_D = BALL_R * 2;

// Cue ball starts on the head spot, the rack apex sits on the foot spot.
export const HEAD_STRING_X = TABLE_W * 0.25;
export const HEAD_SPOT = Object.freeze({ x: TABLE_W * 0.25, y: TABLE_H / 2 });
export const FOOT_SPOT = Object.freeze({ x: TABLE_W * 0.75, y: TABLE_H / 2 });

// Cushion openings (distance from the pocket axis to the cushion tip).
export const CORNER_MOUTH = 34;
export const SIDE_MOUTH = 27;

// Capture circles. Centers sit slightly outside the cushion faces so rail-hugging balls drop.
export const CORNER_CAPTURE_R = 27;
export const SIDE_CAPTURE_R = 25;

// Physics
export const DT = 1 / 120; // seconds per step
export const MAX_SPEED = 1800; // units / s at power 1
export const MIN_SPEED = 60; // units / s at power -> 0
export const ROLL_DECEL = 380; // units / s^2 (constant rolling friction)
export const STOP_SPEED = 6; // below this a ball is at rest
export const BALL_RESTITUTION = 0.96;
export const CUSHION_RESTITUTION = 0.78;
export const CUSHION_TANGENT_DAMP = 0.04;
export const MAX_STEPS = 120 * 30; // hard cap: 30 simulated seconds
export const SUBSTEP_FRACTION = 0.4; // never move more than 0.4 R per substep
export const CONTACT_EPS = 1e-6;

// Rules
export const BREAK_RAIL_BALLS = 4;
export const SHOT_CLOCK_MS = 60000;

export const CUE_ID = 0;
export const EIGHT_ID = 8;
export const BALL_COUNT = 16;

export const POCKET_NAMES = Object.freeze(['TL', 'TM', 'TR', 'BL', 'BM', 'BR']);
