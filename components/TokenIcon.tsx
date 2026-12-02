"use client";
import { useEffect, useState } from "react";
import { logoUrl, assetFromTitle } from "@/lib/logos";
import { thumbBg } from "@/lib/format";

interface Props {
  symbol?: string;
  title?: string;
  size?: number;
  className?: string;
}

export default function TokenIcon({ symbol, title, size = 40, className = "" }: Props) {
  const asset = symbol || (title ? assetFromTitle(title) : null);
  const url = asset ? logoUrl(asset) : null;
  const [failed, setFailed] = useState(false);

  useEffect(() => { setFailed(false); }, [url]);

  const label = asset || (title ? title.charAt(0).toUpperCase() : "?");
  const r = size <= 32 ? "50%" : size <= 40 ? "50%" : "50%";

  if (url && !failed) {
    return (
      <img
        src={url}
        alt={asset ?? ""}
        className={`token-icon ${className}`}
        style={{ width: size, height: size, borderRadius: r }}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <div
      className={`thumb ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: r,
        background: thumbBg(title || symbol || "?"),
        fontSize: size <= 32 ? 14 : size <= 40 ? 16 : 20,
      }}
    >
      {label.charAt(0)}
    </div>
  );
}
