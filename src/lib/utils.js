import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

export function formatCount(value) {
  return Number(value || 0).toLocaleString();
}

export function escapeLabel(value) {
  return String(value ?? "");
}
