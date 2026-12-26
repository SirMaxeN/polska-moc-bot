// Game icons by resource, served by the bot. Whole eggs (pets) and eggshells (the summoning currency) are different things.
export const icons = {
  skill_tickets: 'skill-ticket', skill_cost_x5: 'skill-ticket', mount_keys: 'mount-key', mount_cost: 'mount-key', mounts: 'mount', hammers: 'hammer', pets: 'pet-egg',
  green_vials: 'green-vial', red_vials: 'red-vial', gems: 'gem', shells: 'shells', coins: 'coin',
};
/** Decorative: the label next to it always names the resource. */
export const icon = name => `<img class="icon" src="icons/${icons[name]}.png" alt="" width="30" height="30">`;
