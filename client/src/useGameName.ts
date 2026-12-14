import { useEffect, useState } from "react";
import { DEFAULT_NAME } from "@houseitems/shared";
import { api } from "./api";

/** The app's name: the venue's name for it on a box, else the admin's, else "House Items". */
export function useGameName(): string {
  const [name, setName] = useState(DEFAULT_NAME);
  useEffect(() => {
    api
      .config()
      .then((c) => {
        setName(c.gameName);
        document.title = c.gameName;
      })
      .catch(() => undefined);
  }, []);
  return name;
}
