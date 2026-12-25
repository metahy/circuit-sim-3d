export const REAR_DRIVE = {
  axleX: -4.65,
  axleY: 1.05,
  motorX: -3.36,
  crownZ: 0.335,
  crownTeeth: 16,
  pinionTeeth: 8,
  pinionX: -4.19,
  pinionPhase: Math.PI / 9,
  halfTrack: 3.02
};

export const STEERING = {
  axleX: 4.65,
  motorX: 4.15,
  motorY: 1.32,
  rackX: 4.452,
  rackY: 0.94,
  rackTravelPerRadian: 0.205,
  pitchRadius: 0.18,
  pinionPhase: Math.PI / 30
};

export const POWER_FILTER = {
  inputCap: { x: -1.67, z: 0.66 },
  regulator: { x: -1.57, z: 0.04 }
};
