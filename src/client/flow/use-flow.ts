"use client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { FlowController, type FlowState } from "./controller";

export function useFlow(): { state: FlowState; flow: FlowController } {
  const ref = useRef<FlowController>(undefined);
  ref.current ??= new FlowController();
  const flow = ref.current;
  useEffect(() => { flow.start(); return () => flow.stop(); }, [flow]);
  const state = useSyncExternalStore(flow.subscribe, flow.getState, flow.getState);
  return { state, flow };
}
