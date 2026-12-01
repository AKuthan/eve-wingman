/**
 * Planetary schematics: what one factory cycle consumes and makes. Static game data that
 * ESI's /universe/schematics does not include; generated from CCP's SDE
 * (https://sde.evetech.net/tranquility/latest/planetSchematics.jsonl, December 2026).
 */

export interface Schematic {
  cycleSeconds: number;
  output: { typeId: number; quantity: number };
  inputs: { typeId: number; quantity: number }[];
}

/** schematic id, cycle seconds, output [type, quantity], inputs [type, quantity][] */
const ROWS: [number, number, [number, number], [number, number][]][] = [
  [65, 3600, [9838, 5], [[2389, 40], [3645, 40]]], // Superconductors
  [66, 3600, [9832, 5], [[2390, 40], [3645, 40]]], // Coolant
  [67, 3600, [9830, 5], [[2389, 40], [2390, 40]]], // Rocket Fuel
  [68, 3600, [3691, 5], [[2390, 40], [3683, 40]]], // Synthetic Oil
  [69, 3600, [2317, 5], [[2392, 40], [3683, 40]]], // Oxides
  [70, 3600, [3697, 5], [[2392, 40], [9828, 40]]], // Silicate Glass
  [71, 3600, [9840, 5], [[2389, 40], [2401, 40]]], // Transmitter
  [72, 3600, [2328, 5], [[2398, 40], [3645, 40]]], // Water-Cooled CPU
  [73, 3600, [3689, 5], [[2398, 40], [2399, 40]]], // Mechanical Parts
  [74, 3600, [3828, 5], [[2398, 40], [2400, 40]]], // Construction Blocks
  [75, 3600, [44, 5], [[2399, 40], [2400, 40]]], // Enriched Uranium
  [76, 3600, [9836, 5], [[2400, 40], [2401, 40]]], // Consumer Electronics
  [77, 3600, [9842, 5], [[2401, 40], [9828, 40]]], // Miniature Electronics
  [78, 3600, [2463, 5], [[2393, 40], [2398, 40]]], // Nanites
  [79, 3600, [2329, 5], [[2396, 40], [2399, 40]]], // Biocells
  [80, 3600, [2327, 5], [[2397, 40], [9828, 40]]], // Microfiber Shielding
  [81, 3600, [3775, 5], [[2393, 40], [3779, 40]]], // Viral Agent
  [82, 3600, [3693, 5], [[2393, 40], [2395, 40]]], // Fertilizer
  [83, 3600, [15317, 5], [[2395, 40], [3779, 40]]], // Genetically Enhanced Livestock
  [84, 3600, [3725, 5], [[2395, 40], [2396, 40]]], // Livestock
  [85, 3600, [3695, 5], [[2396, 40], [2397, 40]]], // Polytextiles
  [86, 3600, [2319, 5], [[2393, 40], [3645, 40]]], // Test Cultures
  [87, 3600, [2312, 5], [[3683, 40], [3779, 40]]], // Supertensile Plastics
  [88, 3600, [2321, 5], [[2392, 40], [2397, 40]]], // Polyaramids
  [89, 3600, [17136, 3], [[3691, 10], [9838, 10]]], // Ukomi Superconductor
  [90, 3600, [2344, 3], [[2317, 10], [9832, 10]]], // Condensates
  [91, 3600, [2345, 3], [[3697, 10], [9830, 10]]], // Camera Drones
  [92, 3600, [2346, 3], [[2312, 10], [2319, 10]]], // Synthetic Synapses
  [94, 3600, [17898, 3], [[2321, 10], [9840, 10]]], // High-Tech Transmitter
  [95, 3600, [2348, 3], [[2317, 10], [2329, 10], [9838, 10]]], // Gel-Matrix Biopaste
  [96, 3600, [2349, 3], [[2328, 10], [9832, 10], [9836, 10]]], // Supercomputers
  [97, 3600, [9848, 3], [[3689, 10], [9836, 10]]], // Robotics
  [98, 3600, [2351, 3], [[3828, 10], [9842, 10]]], // Smartfab Units
  [99, 3600, [2352, 3], [[44, 10], [2327, 10]]], // Nuclear Reactors
  [100, 3600, [9834, 3], [[2328, 10], [9840, 10]]], // Guidance Systems
  [102, 3600, [2354, 3], [[2329, 10], [3697, 10]]], // Neocoms
  [103, 3600, [9846, 3], [[2312, 10], [3689, 10], [9842, 10]]], // Planetary Vehicles
  [104, 3600, [2358, 3], [[2463, 10], [3725, 10], [3828, 10]]], // Biotech Research Reports
  [105, 3600, [28974, 3], [[3725, 10], [3775, 10]]], // Vaccines
  [106, 3600, [2360, 3], [[3693, 10], [3695, 10]]], // Industrial Explosives
  [107, 3600, [2361, 3], [[2321, 10], [15317, 10]]], // Hermetic Membranes
  [108, 3600, [12836, 3], [[2329, 10], [2463, 10]]], // Transcranial Microcontroller
  [109, 3600, [17392, 3], [[2312, 10], [2327, 10]]], // Data Chips
  [110, 3600, [2366, 3], [[3695, 10], [3775, 10], [9840, 10]]], // Hazmat Detection Systems
  [111, 3600, [2367, 3], [[2319, 10], [3691, 10], [3693, 10]]], // Cryoprotectant Solution
  [112, 3600, [2870, 1], [[2344, 6], [2393, 40], [9848, 6]]], // Organic Mortar Applicators
  [113, 3600, [2875, 1], [[2351, 6], [3645, 40], [28974, 6]]], // Sterile Conduits
  [114, 3600, [2869, 1], [[2360, 6], [2398, 40], [17136, 6]]], // Nano-Factory
  [115, 3600, [2872, 1], [[2345, 6], [2352, 6], [2361, 6]]], // Self-Harmonizing Power Core
  [116, 3600, [2871, 1], [[2346, 6], [9834, 6], [12836, 6]]], // Recursive Computing Module
  [117, 3600, [2867, 1], [[2354, 6], [17392, 6], [17898, 6]]], // Broadcast Node
  [118, 3600, [2868, 1], [[2348, 6], [2366, 6], [9846, 6]]], // Integrity Response Drones
  [119, 3600, [2876, 1], [[2349, 6], [2358, 6], [2367, 6]]], // Wetware Mainframe
  [121, 1800, [3645, 20], [[2268, 3000]]], // Water
  [122, 1800, [2389, 20], [[2308, 3000]]], // Plasmoids
  [123, 1800, [2390, 20], [[2309, 3000]]], // Electrolytes
  [124, 1800, [3683, 20], [[2310, 3000]]], // Oxygen
  [125, 1800, [2392, 20], [[2311, 3000]]], // Oxidizing Compound
  [126, 1800, [2398, 20], [[2267, 3000]]], // Reactive Metals
  [127, 1800, [2399, 20], [[2270, 3000]]], // Precious Metals
  [128, 1800, [2400, 20], [[2272, 3000]]], // Toxic Metals
  [129, 1800, [2401, 20], [[2306, 3000]]], // Chiral Structures
  [130, 1800, [9828, 20], [[2307, 3000]]], // Silicon
  [131, 1800, [2393, 20], [[2073, 3000]]], // Bacteria
  [132, 1800, [3779, 20], [[2286, 3000]]], // Biomass
  [133, 1800, [2395, 20], [[2287, 3000]]], // Proteins
  [134, 1800, [2396, 20], [[2288, 3000]]], // Biofuels
  [135, 1800, [2397, 20], [[2305, 3000]]], // Industrial Fibers
];

export const SCHEMATICS: ReadonlyMap<number, Schematic> = new Map(
  ROWS.map(([id, cycleSeconds, [typeId, quantity], inputs]) => [
    id,
    { cycleSeconds, output: { typeId, quantity }, inputs: inputs.map(([t, q]) => ({ typeId: t, quantity: q })) },
  ]),
);
