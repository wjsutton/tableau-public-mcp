/**
 * Tests for getVizOfDay tool
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { getVizOfDayTool, VOTD_ENDPOINT } from "./getVizOfDay.js";
import { cachedGet } from "../../utils/cachedApiClient.js";

vi.mock("../../utils/cachedApiClient.js", () => ({
  cachedGet: vi.fn()
}));

vi.mock("../../config.js", () => ({
  getConfig: vi.fn(() => ({
    logLevel: "info",
    cacheEnabled: true,
    maxResultLimit: 1000,
    apiTimeout: 30000,
    baseURL: "https://public.tableau.com",
    cacheMaxEntries: 1000,
    cacheDefaultTTL: 300000,
    maxConcurrency: 3,
    batchDelayMs: 100,
  }))
}));

describe("getVizOfDay", () => {
  let server: Server;
  let tool: ReturnType<typeof getVizOfDayTool>;

  beforeEach(() => {
    server = new Server(
      { name: "test-server", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );
    tool = getVizOfDayTool(server);
    vi.clearAllMocks();
  });

  it("should have correct metadata", () => {
    expect(tool.name).toBe("get_viz_of_day");
    expect(tool.description).toContain("Visualization of the Day");
    expect(tool.annotations?.title).toBe("Get Viz of the Day");
  });

  /** Builds a response in the live API's shape: { contents, startIndex, nextIndex, ... } */
  function votdResponse(contents: unknown[], startIndex = 0) {
    return {
      contents,
      startIndex,
      nextIndex: startIndex + contents.length,
      next: startIndex + contents.length,
      current: startIndex
    };
  }

  it("should fetch VOTD winners successfully", async () => {
    const mockVotd = [
      { title: "Amazing Dashboard", authorDisplayName: "user1", curatedAt: "2024-01-01T00:00:00.000Z" },
      { title: "Beautiful Viz", authorDisplayName: "user2", curatedAt: "2024-01-02T00:00:00.000Z" }
    ];

    vi.mocked(cachedGet).mockResolvedValueOnce(votdResponse(mockVotd));

    const result = await tool.callback({});

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(false);
    const parsed = JSON.parse(value.content[0].text);
    expect(parsed.vizzes).toHaveLength(2);
    expect(parsed.vizzes[0].title).toBe("Amazing Dashboard");
    expect(parsed.page).toBe(0);

    expect(cachedGet).toHaveBeenCalledWith(
      VOTD_ENDPOINT,
      { startIndex: 0, limit: 12 }
    );
  });

  it("should still accept a bare array response", async () => {
    vi.mocked(cachedGet).mockResolvedValueOnce([{ title: "Legacy Shape" }]);

    const result = await tool.callback({});
    const parsed = JSON.parse(result.unwrap().content[0].text);
    expect(parsed.vizzes[0].title).toBe("Legacy Shape");
  });

  it("should paginate by item offset (startIndex), not page number", async () => {
    vi.mocked(cachedGet).mockResolvedValueOnce(votdResponse([], 24));

    await tool.callback({
      page: 2,
      limit: 10 // API only accepts 1 or 12, so the tool always requests 12
    });

    expect(cachedGet).toHaveBeenCalledWith(
      VOTD_ENDPOINT,
      { startIndex: 24, limit: 12 }
    );
  });

  it("should request distinct offsets when fetching multiple pages with maxResults", async () => {
    vi.mocked(cachedGet).mockImplementation(async (_url: string, params?: Record<string, unknown>) => {
      const startIndex = params?.startIndex as number;
      return votdResponse(
        Array.from({ length: 12 }, (_, i) => ({ title: `Viz ${startIndex + i}` })),
        startIndex
      );
    });

    const result = await tool.callback({ maxResults: 30 });
    const parsed = JSON.parse(result.unwrap().content[0].text);

    const offsets = vi.mocked(cachedGet).mock.calls.map(c => (c[1] as { startIndex: number }).startIndex);
    expect(offsets).toEqual([0, 12, 24]);
    const titles = parsed.vizzes.map((v: { title: string }) => v.title);
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles).toHaveLength(30);
  });

  it("should filter by month and year", async () => {
    vi.mocked(cachedGet).mockResolvedValueOnce(votdResponse([
      { title: "Oct", curatedAt: "2024-10-15T12:00:00.000Z" },
      { title: "Nov", curatedAt: "2024-11-15T12:00:00.000Z" }
    ]));

    const result = await tool.callback({ filterMonth: 10, filterYear: 2024 });
    const parsed = JSON.parse(result.unwrap().content[0].text);
    expect(parsed.vizzes.map((v: { title: string }) => v.title)).toEqual(["Oct"]);
  });

  it("should include directUrl in viz results", async () => {
    vi.mocked(cachedGet).mockResolvedValueOnce(votdResponse([
      {
        title: "Sales Analysis",
        authorProfileName: "tableau.user",
        authorDisplayName: "Tableau User",
        workbookRepoUrl: "SalesAnalysis_17164464702070",
        defaultViewRepoUrl: "SalesAnalysis_17164464702070/sheets/Dashboard",
        curatedAt: "2024-01-01T00:00:00.000Z"
      }
    ]));

    const result = await tool.callback({});

    expect(result.isOk()).toBe(true);
    const parsedResponse = JSON.parse(result.unwrap().content[0].text);

    expect(parsedResponse.vizzes[0].directUrl).toBe(
      "https://public.tableau.com/app/profile/tableau.user/viz/SalesAnalysis_17164464702070/Dashboard"
    );
  });

  it("should handle errors", async () => {
    const error = {
      response: {
        status: 500,
        statusText: "Internal Server Error"
      },
      config: { url: VOTD_ENDPOINT },
      isAxiosError: true
    };

    vi.mocked(cachedGet).mockRejectedValueOnce(error);

    const result = await tool.callback({});

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(true);
  });
});
