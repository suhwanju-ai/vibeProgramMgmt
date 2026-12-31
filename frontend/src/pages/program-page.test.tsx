import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Program, ProgramFile } from "../features/programs/program";
import { errorResponse, member, preloadPages, program, renderApp, stubApi } from "../test-utils";

beforeAll(() => preloadPages());

const signedIn = () => Response.json(member);
const PATH = `/programs/${program.id}`;
const NEW_TAB = "noopener noreferrer nofollow";

const file = (id: string, overrides: Partial<ProgramFile> = {}): ProgramFile => ({
  id,
  kind: "installer",
  original_name: `${id}.zip`,
  size: 10 * 1024 ** 2,
  sha256: id.padEnd(64, "0"),
  created_at: "2026-12-25T10:00:00.000Z",
  ...overrides,
});
const image = (id: string) => file(id, { kind: "screenshot", original_name: null });

/** 소개가 없는 프로그램에서 시작한다. */
const bare: Partial<Program> = { features: [], install_guide: "", can_edit: false };

async function open(overrides: Partial<Program> = {}, me = signedIn) {
  stubApi({
    "GET /api/me": [me],
    [`GET /api${PATH}`]: [() => Response.json({ ...program, ...overrides })],
  });
  renderApp(PATH);
  await screen.findByRole("heading", { level: 1, name: "MyTool" });
}
const visitor = () => errorResponse(401, "UNAUTHENTICATED");
const panel = (name: string) => screen.getByRole("region", { name });
const panels = () =>
  within(screen.getByRole("main"))
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);

describe("상세의 패널", () => {
  it("값이 있는 것을 정한 순서로 보여 준다", async () => {
    await open({
      installers: [file("a")],
      description: "# 소개 제목",
      screenshots: [image("s1")],
      usage_guide: "**사용** 글",
    });
    expect(panels()).toEqual([
      "받기",
      "소개",
      "주요 기능",
      "스크린샷",
      "설치와 실행 방법",
      "사용법",
      "변경 이력",
      "의견과 개선 요청",
      "프로그램 정보",
    ]);
    expect(within(panel("소개")).getByRole("heading", { level: 3 })).toHaveTextContent("소개 제목");
    expect(within(panel("사용법")).getByText("사용").tagName).toBe("STRONG");
  });

  it("소개가 하나도 없으면 한 줄로 알리고, 고칠 수 있을 때만 추가를 권한다", async () => {
    await open({ ...bare, can_edit: true });
    expect(panels()).toEqual(["변경 이력", "의견과 개선 요청", "프로그램 정보"]);
    expect(screen.getByText("등록된 소개가 없습니다.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "소개 추가하기" })).toHaveAttribute(
      "href",
      `${PATH}/edit`,
    );
  });

  it("HTML과 이미지뿐인 글은 빈 패널로 남기지 않는다", async () => {
    await open({ ...bare, description: "<div>소개</div>", usage_guide: "![그림](https://a.example/b)" });
    expect(panels()).toEqual(["의견과 개선 요청", "프로그램 정보"]);
    expect(screen.getByText("등록된 소개가 없습니다.")).toBeInTheDocument();
  });

  it("고칠 수 없으면 추가를 권하지 않는다", async () => {
    await open(bare, visitor);
    expect(screen.getByText("등록된 소개가 없습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "소개 추가하기" })).not.toBeInTheDocument();
  });

  it("Markdown이 아닌 값은 글자 그대로 보여 준다", async () => {
    await open({ features: ["**굵게** <b>x</b>"], summary: "# 소개", version: "_1_" });
    expect(screen.getByText("**굵게** <b>x</b>")).toBeInTheDocument();
    expect(screen.getByText("# 소개")).toBeInTheDocument();
    // 제목 아래와 프로그램 정보에 한 번씩 있다.
    expect(screen.getAllByText("_1_")).toHaveLength(2);
  });

  it("프로그램 정보는 분류 말고 빈 값을 뺀다", async () => {
    await open({ version: null, tags: [], tech_stack: [], supported_os: [] });
    const names = within(panel("프로그램 정보")).getAllByRole("term");
    expect(names.map((name) => name.textContent)).toEqual([
      "등록자",
      "분류",
      "등록일",
      "최근 수정일",
    ]);
    expect(within(panel("프로그램 정보")).getByText("분류 없음")).toBeInTheDocument();
  });

  it("프로그램 정보를 모두 보여 주고 태그는 목록으로 간다", async () => {
    await open({
      category: { id: "c", name: "유틸리티" },
      github_url: "https://github.com/example/mytool",
    });
    const info = within(panel("프로그램 정보"));
    for (const text of ["홍길동", "1.2.0", "유틸리티", "Windows, macOS", "Python"]) {
      expect(info.getByText(text)).toBeInTheDocument();
    }
    expect(info.getAllByText("2026년 12월 25일")).toHaveLength(2);
    expect(info.getByRole("link", { name: "사진" })).toHaveAttribute(
      "href",
      `/?${new URLSearchParams({ tag: "사진" })}`,
    );
    const github = info.getByRole("link", { name: "GitHub 저장소(새 탭)" });
    expect(github).toHaveAttribute("href", "https://github.com/example/mytool");
    expect(github).toHaveAttribute("rel", NEW_TAB);
  });

  it("스크린샷은 새 탭으로 크게 열고, 받지 못하면 알린다", async () => {
    await open({ screenshots: [image("s1"), image("s2")] });
    const link = screen.getByRole("link", { name: "스크린샷 2 크게 보기(새 탭)" });
    expect(link).toHaveAttribute("href", "/api/files/s2");
    expect(link).toHaveAttribute("target", "_blank");
    const picture = screen.getByAltText("MyTool 스크린샷 2");
    expect(picture).toHaveAttribute("loading", "lazy");

    fireEvent.error(picture);

    expect(screen.getByText("이미지를 불러오지 못했습니다.")).toBeInTheDocument();
    expect(link).not.toBeInTheDocument();
    expect(screen.getByAltText("MyTool 스크린샷 1")).toBeInTheDocument();
  });
});

describe("상세의 버튼", () => {
  it("웹사이트는 바로 가기와 호스트를 보여 주고 받기는 없다", async () => {
    await open({ type: "website", website_url: "https://example.com/start" }, visitor);
    const link = screen.getByRole("link", { name: "바로 가기(새 탭)" });
    expect(link).toHaveAttribute("href", "https://example.com/start");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", NEW_TAB);
    expect(screen.getByText("example.com")).toBeInTheDocument();
    expect(panels()).not.toContain("받기");
  });

  it("앱은 있는 스토어만 보여 준다", async () => {
    await open({
      type: "app",
      store_urls: {
        google_play: "https://play.google.com/store/apps/details?id=a",
        app_store: null,
        other: "https://store.example.com",
      },
    });
    const links = within(panel("받기")).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Google Play로 이동(새 탭)",
      "다른 스토어로 이동(새 탭)",
    ]);
    expect(within(panel("받기")).getByText("play.google.com")).toBeInTheDocument();
    expect(screen.queryByText(/악성 코드/)).not.toBeInTheDocument();
  });

  it("http와 https가 아닌 주소는 버튼을 그리지 않는다", async () => {
    await open({
      website_url: "javascript:alert(1)",
      download_url: "data:text/html,x",
      github_url: "/admin",
      store_urls: { google_play: "//evil.example", app_store: "ftp://a.example", other: "" },
    });
    expect(screen.queryByRole("link", { name: /새 탭/ })).not.toBeInTheDocument();
    expect(panels()).not.toContain("받기");
    expect(screen.queryByText("GitHub")).not.toBeInTheDocument();
  });

  it("설치 파일의 정보와 SHA-256 전체를 보여 준다", async () => {
    await open({ installers: [file("a")], download_url: "https://example.com/get" });
    const downloads = within(panel("받기"));
    expect(downloads.getByText(/악성 코드 검사를 하지 않습니다/)).toBeInTheDocument();
    expect(downloads.getByText("a.zip")).toBeInTheDocument();
    expect(downloads.getByText(/^10MB · 등록자/)).toHaveTextContent(
      "10MB · 등록자 홍길동 · 2026년 12월 25일",
    );
    expect(downloads.getByText("a".padEnd(64, "0"))).toBeInTheDocument();
    const download = downloads.getByRole("link", { name: "다운로드" });
    expect(download).toHaveAttribute("href", "/api/files/a");
    expect(download).toHaveAttribute("download");
    expect(downloads.getByRole("link", { name: "다운로드 페이지(새 탭)" })).toBeInTheDocument();
  });

  it("설치 파일이 여러 개면 낭독 이름에 파일 이름을 넣고 그 파일의 SHA-256을 복사한다", async () => {
    const user = userEvent.setup();
    await open({ installers: [file("a"), file("b")] });
    expect(screen.getByRole("link", { name: "b.zip 다운로드" })).toHaveAttribute(
      "href",
      "/api/files/b",
    );

    await user.click(screen.getByRole("button", { name: "b.zip SHA-256 복사" }));

    expect((await screen.findByText("복사했습니다.")).parentElement).toHaveAttribute(
      "role",
      "status",
    );
    expect(await navigator.clipboard.readText()).toBe("b".padEnd(64, "0"));
  });

  it("복사가 거절되면 알리고, 복사할 수 없는 환경이면 버튼이 없다", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    await open({ installers: [file("a")] });
    await user.click(screen.getByRole("button", { name: "SHA-256 복사" }));
    expect(await screen.findByText(/^복사하지 못했습니다\./)).toBeInTheDocument();
  });

  it("복사할 수 없는 환경이면 복사 버튼이 없다", async () => {
    vi.spyOn(navigator, "clipboard", "get").mockReturnValue(undefined as never);
    await open({ installers: [file("a")] });
    expect(screen.getByRole("link", { name: "다운로드" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "SHA-256 복사" })).not.toBeInTheDocument();
  });
});

describe("Markdown 미리보기", () => {
  const input = (name: string) => screen.queryByRole("textbox", { name });
  const toggle = (name: string) => screen.getByRole("button", { name: `${name} 미리보기` });
  const result = (name: string) => screen.queryByRole("region", { name: `${name} 미리보기 결과` });

  async function openForm() {
    const stub = stubApi({
      "GET /api/me": [signedIn],
      [`GET /api${PATH}`]: [() => Response.json(program)],
      [`PATCH /api${PATH}`]: [
        () => errorResponse(422, "VALIDATION_ERROR", { description: "서버의 이유" }),
      ],
    });
    renderApp(`${PATH}/edit`);
    await screen.findByRole("heading", { level: 1, name: "프로그램 수정" });
    return stub;
  }

  it("입력란 자리에 결과를 보여 주고, 돌아오면 입력이 남아 있다", async () => {
    await openForm();
    const text = "**굵게** <b>HTML</b> ![그림](https://evil.example/a.png)";
    fireEvent.change(input("상세 소개")!, { target: { value: text } });
    expect(toggle("상세 소개")).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(toggle("상세 소개"));

    expect(toggle("상세 소개")).toHaveAttribute("aria-pressed", "true");
    expect(toggle("상세 소개")).toHaveFocus();
    expect(input("상세 소개")).not.toBeInTheDocument();
    expect(result("상세 소개")).toHaveTextContent(/^굵게 HTML$/);
    expect(result("상세 소개")!.querySelector("img")).toBeNull();
    // 다른 입력란은 그대로다.
    expect(input("사용법")).toBeInTheDocument();

    await userEvent.click(toggle("상세 소개"));
    expect(input("상세 소개")).toHaveValue(text);
    expect(result("상세 소개")).not.toBeInTheDocument();
  });

  it("비었거나 보여 줄 것이 없으면 알린다", async () => {
    await openForm();
    fireEvent.change(input("상세 소개")!, { target: { value: "<div>소개</div>" } });
    await userEvent.click(toggle("상세 소개"));
    expect(result("상세 소개")).toHaveTextContent(
      "보여 줄 내용이 없습니다. HTML과 이미지는 표시되지 않습니다.",
    );
    await userEvent.click(toggle("사용법"));
    expect(result("사용법")).toHaveTextContent("입력한 내용이 없습니다.");
  });

  it("보내기 전의 오류면 입력으로 되돌려 초점을 옮긴다", async () => {
    const { calls } = await openForm();
    fireEvent.change(input("설치와 실행 방법")!, { target: { value: "가".repeat(10_001) } });
    await userEvent.click(toggle("설치와 실행 방법"));
    await userEvent.click(toggle("사용법"));

    await userEvent.click(screen.getByRole("button", { name: "저장" }));

    expect(await screen.findByText("오류: 10,000자까지 입력할 수 있습니다.")).toBeInTheDocument();
    expect(input("설치와 실행 방법")).toHaveFocus();
    expect(result("사용법")).toBeInTheDocument();
    expect(calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(0);
  });

  it("앞뒤 공백을 저장할 때와 같게 없애고 보여 준다", async () => {
    await openForm();
    const text = "\n    npm install\n\n다른 문단\n\n    ";
    fireEvent.change(input("상세 소개")!, { target: { value: text } });

    await userEvent.click(toggle("상세 소개"));

    // 들여 쓴 첫 줄은 상세에서 코드 블록이 아니다.
    const paragraphs = result("상세 소개")!.querySelectorAll("p");
    expect([...paragraphs].map((node) => node.textContent)).toEqual(["npm install", "다른 문단"]);
    expect(result("상세 소개")!.querySelector("pre")).toBeNull();
    await userEvent.click(toggle("상세 소개"));
    expect(input("상세 소개")).toHaveValue(text);
  });

  it("미리보기 중에도 저장하고, 서버의 오류면 입력으로 되돌려 초점을 옮긴다", async () => {
    const { calls } = await openForm();
    fireEvent.change(input("상세 소개")!, { target: { value: "새 소개" } });
    await userEvent.click(toggle("상세 소개"));

    await userEvent.click(screen.getByRole("button", { name: "저장" }));

    expect(await screen.findByText("오류: 서버의 이유")).toBeInTheDocument();
    expect(input("상세 소개")).toHaveFocus();
    const [, init] = calls.find(([, options]) => options?.method === "PATCH")!;
    expect(JSON.parse(String(init!.body))).toMatchObject({ description: "새 소개" });
  });
});

describe("상세로 옮긴 초점", () => {
  // 제목이 나타나고 초점이 따로 옮겨지면 그 사이에 누른 키가 사라지고, 초점을 보는 시험이 가끔 실패한다.
  it.each([
    ["받아 둔 값이 없어 제목이 늦게 나타날 때", false],
    ["받아 둔 값이 있어 제목이 바로 나타날 때", true],
  ])("%s 제목과 함께 옮긴다", async (_, visited) => {
    stubApi({
      "GET /api/me": [signedIn],
      [`GET /api${PATH}`]: Array.from({ length: 3 }, () => () => Response.json(program)),
    });
    const { router } = renderApp(visited ? PATH : `${PATH}/edit`);
    await screen.findByRole("heading", { level: 1, name: visited ? "MyTool" : "프로그램 수정" });
    if (visited) {
      await act(() => router.navigate(`${PATH}/edit`));
      await screen.findByRole("heading", { level: 1, name: "프로그램 수정" });
    }
    const focused: (Element | null)[] = [];
    const observer = new MutationObserver(() => {
      if (document.querySelector("h1")?.textContent === "MyTool") focused.push(document.activeElement);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    void router.navigate(PATH);

    const title = await screen.findByRole("heading", { level: 1, name: "MyTool" });
    observer.disconnect();
    expect(focused[0]).toBe(title);
  });
});
