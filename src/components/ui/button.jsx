import { Slot } from "@radix-ui/react-slot";
import { cva } from "class-variance-authority";
import { cn } from "../../lib/utils";

const buttonVariants = cva("ll-button", {
  variants: {
    variant: {
      default: "ll-button-default",
      secondary: "ll-button-secondary",
      ghost: "ll-button-ghost"
    },
    size: {
      sm: "ll-button-sm",
      md: "ll-button-md",
      icon: "ll-button-icon"
    }
  },
  defaultVariants: {
    variant: "default",
    size: "md"
  }
});

export function Button({ className, variant, size, asChild = false, ...props }) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
