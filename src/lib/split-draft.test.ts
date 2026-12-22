import { fillFriendNames, nextFriendName } from "./split-draft";

function eq(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: ${JSON.stringify(actual)}`);
  }
}

eq(nextFriendName([]), "朋友 1", "first friend");
eq(nextFriendName(["朋友 1"]), "朋友 2", "second friend");
eq(nextFriendName(["朋友 2"]), "朋友 1", "never repeats a name still in the list");
eq(nextFriendName(["小明", "朋友 1 "]), "朋友 2", "ignores spaces");
eq(fillFriendNames(["", "小明", " "]), ["朋友 1", "小明", "朋友 2"], "blank names are filled");
eq(fillFriendNames(["", "朋友 1"]), ["朋友 2", "朋友 1"], "filled names stay unique");

console.log("split-draft tests ok");
