import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { nativeViewerErrorMessage, handoffDownloadedFile } from "../../lib/attachmentDownload";
import { useThreadShell } from "../../state/entities";
import {
  isActive,
  withDownloadedFile,
  removeDownload,
  renameDownload,
  useDownloads,
  type Download,
} from "../../state/downloadHistory";
import { startDownload } from "../../state/downloads";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";

function size(bytes: number) {
  if (bytes < 1000) return bytes + " B";
  if (bytes < 1e6) return Math.round(bytes / 1000) + " KB";
  if (bytes < 1e9) return (bytes / 1e6).toFixed(1) + " MB";
  return (bytes / 1e9).toFixed(2) + " GB";
}

function Action({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="min-h-11 justify-center px-2 android:min-h-12"
    >
      <Text className="font-t3-medium text-adaptive-sky-600-400">{label}</Text>
    </Pressable>
  );
}
function DownloadRow({ item, remove }: { item: Download; remove: () => void }) {
  const gt = useGT();
  const { source, state, gallery } = item;
  const origin =
    source && "resource" in source && source.threadId
      ? { environmentId: source.environmentId, threadId: source.threadId }
      : null;
  const thread = useThreadShell(origin);
  const open = useSelectWorkspaceDetail();
  const [busy, setBusy] = useState(false);
  const file = state.phase === "saved" && !gallery;
  const total = state.phase === "download" ? state.progress.totalBytes : 0;
  const percent = total > 0 ? Math.min(99, Math.floor((item.bytes * 100) / total)) : null;
  const status =
    state.phase === "download"
      ? state.stalled
        ? gt`No progress`
        : item.bytes === 0
          ? gt`Connecting…`
          : percent === null
            ? gt`Downloading…`
            : percent + "%"
      : state.phase === "library"
        ? gallery
          ? gt`Saving to gallery…`
          : gt`Saving…`
        : state.phase === "saved"
          ? gallery
            ? Platform.OS === "ios"
              ? gt`Saved to Photos`
              : gt`Saved to gallery`
            : gt`On this device`
          : state.phase === "unconfirmed"
            ? gt`Check your gallery before retrying`
            : state.phase === "missing"
              ? gt`File not found`
              : state.phase === "cancelled"
                ? gt`Cancelled`
                : state.phase === "failed" && state.reason
                  ? state.reason
                  : gt`Download failed`;
  const openFile = async (share: boolean) => {
    if (busy || !file) return;
    setBusy(true);
    try {
      await withDownloadedFile(item, (uri) =>
        handoffDownloadedFile(
          uri,
          item,
          share ? "share" : Platform.OS === "ios" ? "quick-look" : "view",
        ),
      );
    } catch (error) {
      if (share) Dialog.alert(gt`Could not share file`);
      else Dialog.alert(gt`Could not open preview`, nativeViewerErrorMessage(error));
    }
    setBusy(false);
  };
  const rename = () =>
    Dialog.prompt({
      title: gt`Rename`,
      initialValue: item.name,
      confirmText: gt`Save`,
      onConfirm: (value) => {
        try {
          renameDownload(item.id, value.trim());
        } catch {
          Dialog.alert(gt`Could not rename file`);
        }
      },
    });
  return (
    <View className="mb-3 rounded-[20px] bg-grouped-card px-4 py-3">
      <View className="flex-row items-center gap-3">
        <View className="size-10 items-center justify-center rounded-xl bg-subtle">
          <SymbolView
            name={gallery ? "play.fill" : "doc"}
            size={21}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <Pressable
          className="min-h-11 flex-1 justify-center"
          disabled={!file || busy}
          onPress={() => void openFile(false)}
          accessibilityRole={file ? "button" : "text"}
        >
          <Text numberOfLines={2} className="font-t3-medium text-foreground">
            {item.name}
          </Text>
          <Text className="mt-1 text-xs tabular-nums text-foreground-muted">
            {[
              status,
              item.bytes || file ? size(item.bytes) + (total > 0 ? " / " + size(total) : "") : null,
              state.phase === "download" && !state.stalled && item.speed > 0
                ? size(item.speed) + "/s"
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </Pressable>
        {state.phase === "download" ? (
          <Action label={gt`Cancel`} onPress={state.cancel} />
        ) : state.phase === "library" || busy ? null : (
          <Menu
            actions={[
              ...(file
                ? [
                    { id: "preview", title: gt`Preview` },
                    { id: "share", title: gt`Share` },
                    { id: "rename", title: gt`Rename` },
                  ]
                : []),
              {
                id: "delete",
                title: file ? gt`Delete` : gt`Remove`,
                attributes: { destructive: true },
              },
            ]}
            onPressAction={({ nativeEvent }) => {
              switch (nativeEvent.event) {
                case "preview":
                  void openFile(false);
                  break;
                case "share":
                  void openFile(true);
                  break;
                case "rename":
                  rename();
                  break;
                case "delete":
                  remove();
                  break;
              }
            }}
          >
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt`More`}
              className="size-11 items-center justify-center"
            >
              <SymbolView
                name="ellipsis"
                size={20}
                type="monochrome"
                tintColorClassName="accent-icon-muted"
              />
            </View>
          </Menu>
        )}
      </View>
      {state.phase === "download" && percent !== null ? (
        <View className="mt-3 h-1.5 overflow-hidden rounded-full bg-subtle-strong">
          <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
        </View>
      ) : null}
      <View className="flex-row items-center justify-between">
        {origin ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => open({ name: "Thread", params: origin })}
            className="min-h-11 flex-1 justify-center"
          >
            <Text numberOfLines={1} className="text-sm text-adaptive-sky-600-400">
              {thread?.title ?? gt`Open chat`}
            </Text>
          </Pressable>
        ) : null}
        {!isActive(item) && state.phase !== "saved" && source ? (
          <Action label={gt`Retry`} onPress={() => startDownload(source, item.id)} />
        ) : null}
      </View>
    </View>
  );
}
function removeItem(row: Download) {
  removeDownload(row.id);
}
export function DownloadsScreen() {
  const gt = useGT();
  const rows = useDownloads();
  const inset = useSafeAreaInsets();
  const workspace = useWorkspaceTabControls();
  const active = rows.filter(isActive);
  const history = rows.filter((row) => !isActive(row));
  const used = history.reduce(
    (sum, row) => sum + (row.state.phase === "saved" && !row.gallery ? row.bytes : 0),
    0,
  );
  const remove = (items: Download[]) =>
    Dialog.confirm({
      title: items.length === 1 ? items[0]!.name : gt`Clear downloads?`,
      message: gt`Only app copies and download records will be removed. Originals and gallery files are kept.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        let failed = false;
        for (const row of items) {
          try {
            removeItem(row);
          } catch {
            failed = true;
          }
        }
        if (failed) Dialog.alert(gt`Could not delete file`);
      },
    });
  return (
    <SettingsScreen workspaceRoot title={gt`Downloads`}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        extraData={active.length}
        data={[...active, ...history]}
        keyExtractor={(item) => item.id}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 18,
          paddingBottom: Math.max(workspace?.bottomClearance ?? 0, inset.bottom, 80) + 20,
        }}
        ListHeaderComponent={
          <View className="mb-4 mt-3 flex-row items-center justify-between">
            <View>
              <Text className="text-xs text-foreground-muted">{gt`App storage`}</Text>
              <Text className="text-2xl font-t3-bold tabular-nums text-foreground">
                {size(used)}
              </Text>
            </View>
            {history.length ? (
              <Action label={gt`Clear downloads`} onPress={() => remove(history)} />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          <Text className="py-16 text-center text-foreground-muted">{gt`No downloads yet`}</Text>
        }
        renderItem={({ item, index }) => (
          <>
            {index === 0 || index === active.length ? (
              <Text className="mb-2 mt-2 font-t3-medium text-foreground-muted">
                {index === active.length ? gt`History` : gt`In progress`}
              </Text>
            ) : null}
            <DownloadRow item={item} remove={() => remove([item])} />
          </>
        )}
      />
    </SettingsScreen>
  );
}
