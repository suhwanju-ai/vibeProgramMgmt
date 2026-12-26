import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useNavigation } from "react-router";

import { countCharacters } from "../auth/fields";
import { cleanText, MAX_QUERY } from "./conditions";

const DELAY = 300;

/** 검색 입력란의 글. 입력이 멈추면 `onSearch`로 보내고, 주소가 다른 이유로 바뀌면 따라간다. */
export function useSearchText(q: string, onSearch: (q: string) => void) {
  const [text, setText] = useState(q);
  /** 이 입력란이 아는 주소의 값. 직접 보낸 값이 돌아온 것이면 입력하던 글을 덮어쓰지 않는다. */
  const known = useRef(q);
  const composing = useRef(false);
  const navigation = useNavigation();
  const error =
    countCharacters(cleanText(text)) > MAX_QUERY
      ? `${MAX_QUERY}자까지 입력할 수 있습니다.`
      : undefined;

  function search() {
    const next = cleanText(text);
    if (error || next === q) return;
    known.current = next;
    onSearch(next);
  }

  const searchAfterDelay = useEffectEvent(() => {
    // 다른 화면으로 가는 중에 주소를 바꾸면 그 이동이 취소된다.
    if (navigation.state === "idle") search();
  });
  useEffect(() => {
    const timer = setTimeout(() => searchAfterDelay(), DELAY);
    return () => clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    if (q === known.current) return;
    known.current = q;
    // 한글을 조합하는 중에 값을 바꾸면 글자가 깨진다. 조합이 끝나면 입력한 글로 다시 검색한다.
    if (!composing.current) setText(q);
  }, [q]);

  return {
    search,
    clear: () => setText(""),
    inputProps: {
      value: text,
      error,
      onChange: (event: { target: { value: string } }) => setText(event.target.value),
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: () => {
        composing.current = false;
      },
    },
  };
}
