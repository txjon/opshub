"use client";
import { useEffect, useState } from "react";

// A file's thumbnail or, when Drive has no picture of it (an AI, a PDF, a
// layered PSD), a labelled tile with its type and name. Never a blank square.
export default function FileThumb({ src, name, fit = "cover" }: { src: string; name: string | null | undefined; fit?: "cover" | "contain" }) {
  const [bad, setBad] = useState(false);
  useEffect(() => { setBad(false); }, [src]);
  if (bad) {
    const ext = ((name || "").split(".").pop() || "file").toUpperCase().slice(0, 4);
    return (
      <span title={name || undefined} style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, width: "100%", height: "100%", background: "#fff", color: "#333", padding: 4, boxSizing: "border-box", textAlign: "center" }}>
        <span style={{ fontSize: 12, fontWeight: 900, letterSpacing: "0.04em" }}>{ext}</span>
        <span style={{ fontSize: 8.5, color: "#777", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{(name || "").replace(/\.[a-z0-9]+$/i, "")}</span>
      </span>
    );
  }
  return <img src={src} alt={name || ""} referrerPolicy="no-referrer" draggable={false} onError={() => setBad(true)} style={{ width: "100%", height: "100%", objectFit: fit, display: "block" }} />;
}
