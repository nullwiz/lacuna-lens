import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";

export function ScrollArea({ children, className = "" }) {
  return (
    <ScrollAreaPrimitive.Root className={`ll-scroll ${className}`}>
      <ScrollAreaPrimitive.Viewport className="ll-scroll-viewport">
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollAreaPrimitive.Scrollbar className="ll-scrollbar" orientation="vertical">
        <ScrollAreaPrimitive.Thumb className="ll-scroll-thumb" />
      </ScrollAreaPrimitive.Scrollbar>
    </ScrollAreaPrimitive.Root>
  );
}
