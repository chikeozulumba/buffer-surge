import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// tailwind-merge needs Surge's extra type-scale names (theme.css), or it
// reads text-md / text-display as colours and drops the real colour class.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["md", "display"] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
