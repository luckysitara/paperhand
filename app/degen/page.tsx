"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function DegenRedirect() {
  const router = useRouter();
  useEffect(() => { router.replace("/?feed=degen"); }, [router]);
  return null;
}
