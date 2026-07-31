import type { Variants } from 'framer-motion';

const prefersReducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Only the durations collapse, never the keyframes - the hidden state has to stay identical
// between server and client render or hydration flags a style mismatch.
const containerDuration = prefersReducedMotion ? 0 : 0.25;
const itemDuration = prefersReducedMotion ? 0 : 0.18;
const stagger = prefersReducedMotion ? 0 : 0.05;

/** Entrance for a whole widget or section. Drive it with initial="hidden" animate="visible". */
export const fadeInUp: Variants = {
  hidden: { opacity: 0, y: 8 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: containerDuration, ease: 'easeOut' },
  },
};

/**
 * Wrapper that walks its children in. Children need a `variants` prop and must not set their
 * own initial/animate, otherwise they opt out of the parent's label and the stagger is lost.
 */
export const staggerContainer: Variants = {
  hidden: {},
  visible: {
    transition: { staggerChildren: stagger, delayChildren: stagger },
  },
};

/** Child variant for rows and stat cards inside a staggerContainer. */
export const listItemFadeUp: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: itemDuration, ease: 'easeOut' },
  },
};
