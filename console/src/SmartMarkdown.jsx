import { useEffect, useRef } from "react";
import { renderSmartMarkdown } from "@chatengine/smartmd-renderer";

export default function SmartMarkdown({ source, streaming }) {
  const root = useRef(null);
  useEffect(() => {
    const element = root.current;
    let active = true;
    const frame = requestAnimationFrame(() => {
      renderSmartMarkdown(source, element, { renderDiagrams: !streaming }).catch(() => {
        if (active) {
          const fallback = document.createElement("pre");
          fallback.textContent = source;
          element.replaceChildren(fallback);
        }
      });
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [source, streaming]);
  return <div className="markdown" ref={root} />;
}
