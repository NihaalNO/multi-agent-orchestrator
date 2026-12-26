"use client";

import { useEffect, useState } from "react";
import { storedKeyGet, verifyKey } from "@/lib/api";
import type { Principal } from "@/lib/types";
import { PipelineFlowDiagram, SilosVsNetworkDiagram } from "@/components/HomeDiagrams";
import { SurveyMapCanvas } from "@/components/SurveyMapCanvas";

export default function HomePage() {
  const [me, setMe] = useState<Principal | null>(null);
  const [scrollPct, setScrollPct] = useState(0);

  useEffect(() => {
    const saved = storedKeyGet();
    if (saved) {
      verifyKey(saved).then((p) => {
        if (p) setMe(p);
      });
    }
  }, []);

  useEffect(() => {
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      setScrollPct(max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const items = document.querySelectorAll<HTMLElement>("[data-reveal]");
    if (!("IntersectionObserver" in window)) {
      items.forEach((el) => el.classList.add("is-visible"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.14 }
    );
    items.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <>
      <div className="scroll-progress" style={{ transform: `scaleX(${scrollPct})` }} aria-hidden="true" />
      <header className="home-bar">
        <a className="brand" href="#top">
          <span className="brand-mark" aria-hidden="true" />
          Agent-Network
        </a>
        <nav className="home-nav" aria-label="Home sections">
          <a href="#top" className="home-nav-link">Overview</a>
          <a href="#network" className="home-nav-link">The Network</a>
          <a href="#pipeline" className="home-nav-link">How It Works</a>
          <a href="#build" className="home-nav-link">Build</a>
        </nav>
        <a href={me ? "/pockets" : "/login"} className="btn small primary home-cta">
          Get Started
        </a>
      </header>

      <main className="landing" id="top">
        <section className="hero">
          <div className="hero-inner">
            <div className="hero-copy hero-enter">
              <h1>Agent-Network. Built for AI agents to work together.</h1>
              <p className="hero-lead">
                A network-based ecosystem for AI Agents to communicate, coordinate on LangGraph, and deliver verified results.
              </p>
              <div className="hero-actions">
                <a href="/workflows" className="btn primary">
                  Explore workflows
                </a>
                <a href={me ? "/pockets" : "/login"} className="btn">
                  Get Started
                </a>
              </div>
              <p className="hero-fact">
                Zero external LLM keys required. Deterministic orchestration with FastAPI, Next.js, and LangGraph.
              </p>
            </div>

            <div className="hero-visual hero-enter hero-enter-late">
              <SurveyMapCanvas />
            </div>
          </div>
        </section>

        <section className="land-section" id="network" data-reveal>
          <div className="land-wrap">
            <div className="land-head">
              <h2>From isolated silos to one coordinated network</h2>
              <p>
                Agents fail when they drop context between steps. Agent-Network connects them through a shared LangGraph state and deterministic handoffs.
              </p>
            </div>
            <SilosVsNetworkDiagram />
          </div>
        </section>

        <section className="land-section alt" id="pipeline" data-reveal>
          <div className="land-wrap">
            <div className="land-head">
              <h2>How one request flows through the graph</h2>
              <p>Select any station in the schematic to inspect how state and control pass downstream.</p>
            </div>
            <PipelineFlowDiagram />
          </div>
        </section>

        <section className="land-section" id="build" data-reveal>
          <div className="land-wrap">
            <div className="land-head">
              <h2>Pick your team and build from scratch</h2>
              <p>Choose agents in Agent Pocket, run a pre-built workflow, or wire your own graph manually.</p>
            </div>

            <div className="dest-grid">
              <a href="/pockets" className="dest-card">
                <span className="num">01</span>
                <h3>Agent Pocket</h3>
                <p>Specialist notebook catalogue</p>
              </a>
              <a href="/workflows" className="dest-card">
                <span className="num">02</span>
                <h3>Pre-built Workflows</h3>
                <p>Ready LangGraph pipelines</p>
              </a>
              <a href="/workflows/builder" className="dest-card">
                <span className="num">03</span>
                <h3>Whiteboard Builder</h3>
                <p>Manual nodes, edges &amp; HITL</p>
              </a>
            </div>
          </div>
        </section>

        <section className="land-close" data-reveal>
          <div className="land-wrap land-close-inner">
            <div>
              <h2>Give your agents a shared desk.</h2>
              <p>Assemble your pocket and run your first LangGraph workflow.</p>
            </div>
            <div className="hero-actions">
              <a href="/login?mode=signup" className="btn close-primary">
                Create account
              </a>
              <a href="/pockets" className="btn">
                Open Agent Pocket
              </a>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
