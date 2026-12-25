import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom에는 scrollTo가 없다.
window.scrollTo = vi.fn();

afterEach(cleanup);
