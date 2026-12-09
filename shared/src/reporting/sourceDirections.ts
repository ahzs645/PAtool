/** Interpret configured direction labels; never invent a bearing for unrecognized text. */
export function reportSourceDirectionAngle(direction: string): number | null {
  const normalized = direction.trim().toLowerCase().replace(/[\s-]+/g, "");
  const names = ["north", "northnortheast", "northeast", "eastnortheast", "east", "eastsoutheast", "southeast", "southsoutheast", "south", "southsouthwest", "southwest", "westsouthwest", "west", "westnorthwest", "northwest", "northnorthwest"];
  const abbreviations = ["n", "nne", "ne", "ene", "e", "ese", "se", "sse", "s", "ssw", "sw", "wsw", "w", "wnw", "nw", "nnw"];
  const index = Math.max(names.indexOf(normalized), abbreviations.indexOf(normalized));
  if (index >= 0) return index * 22.5;
  if (!/^\d+(?:\.\d+)?°?$/.test(normalized)) return null;
  const angle = Number(normalized.replace("°", ""));
  return angle >= 0 && angle <= 360 ? angle % 360 : null;
}
