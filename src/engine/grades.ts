/**
 * How good a guard is.
 *
 * The player's own men are always elite and never appear here. These are for the
 * other side, so that a big compound can be full of men who are not much good and a
 * small house can be held by three who are.
 */

import type { Grade } from './types';

export interface GradeOf {
  label: string;
  /** How well he shoots, and how fast he is to it. The player's men are 0.9. */
  skill: number;
  /** What is left of his aim on top of that. */
  aim: number;
  /** How well he stands being shot at. */
  nerve: number;
  /** How quickly he notices what is not certain. */
  eyes: number;
  armour: number;
  frags: number;
  /** Leans round a corner, and stops to shoot a man who is right in front of him. */
  drilled: boolean;
  /** Metres within which the others know at once what he has seen. A bad lot has no radios. */
  tells: number;
  /** Metres his throw misses by. */
  stray: number;
  says: string;
}

export const GRADES: Record<Grade, GradeOf> = {
  bad: { label: 'BAD', skill: 0.2, aim: 0.5, nerve: 0.2, eyes: 0.7, armour: 0, frags: 0, drilled: false, tells: 45, stray: 0, says: 'Slow, wild, and gets his head down early. No radio, no grenades' },
  medium: { label: 'MEDIUM', skill: 0.55, aim: 1, nerve: 0.45, eyes: 1, armour: 0, frags: 1, drilled: true, tells: 90, stray: 1.6, says: 'Leans round corners. Every second one has a grenade' },
  elite: { label: 'ELITE', skill: 0.9, aim: 1, nerve: 0.85, eyes: 1.25, armour: 0.35, frags: 2, drilled: true, tells: 140, stray: 0.7, says: 'As good as your men, with armour and two grenades' },
};
