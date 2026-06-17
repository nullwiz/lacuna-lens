import { cn } from "../../lib/utils";

export function Input({ className, ...props }) {
  return <input className={cn("ll-input", className)} {...props} />;
}

export function Label({ className, children, value, ...props }) {
  return (
    <label className={cn("ll-label", className)} {...props}>
      <span>{children}</span>
      {value !== undefined ? <span className="ll-label-value">{value}</span> : null}
    </label>
  );
}
