"use client";

import * as React from "react";
import { photoUrl } from "@/lib/account/model";
import { initials } from "@/lib/users/model";
import { cn } from "@/lib/utils";

/** A person's photo when they set one, else their initials. A photo that
 *  fails to load (removed meanwhile, no longer in the workspace) falls back
 *  to the initials. `tone`: the classes of the initials circle. */
export function UserAvatar({
  userId,
  name,
  email = "",
  photoVersion,
  size = 36,
  tone = "bg-violet-soft text-violet",
  className,
}: {
  userId: string | null | undefined;
  name: string;
  email?: string;
  photoVersion: string | null | undefined;
  size?: number;
  tone?: string;
  className?: string;
}) {
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [userId, photoVersion]);
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) };
  if (userId && photoVersion && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a small private, versioned image from our own API
      <img
        src={photoUrl(userId, photoVersion)}
        alt=""
        aria-hidden
        width={size}
        height={size}
        onError={() => setFailed(true)}
        className={cn("shrink-0 rounded-full object-cover", className)}
        style={style}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-bold", tone, className)}
      style={style}
    >
      {initials(name, email)}
    </span>
  );
}
