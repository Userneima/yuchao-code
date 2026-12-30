import { useGT } from "gt-react-native";
import { View } from "react-native";
import { Toast } from "../../components/ui/Toast";
import { useBarInset } from "../../components/ui/useBarInset";
import { useDownloadNotice, showDownloadNotice } from "../../state/downloadNotice";

export function DownloadNotice() {
  const notice = useDownloadNotice();
  const gt = useGT();
  const top = useBarInset() + 8;
  if (!notice) return null;
  return (
    <View pointerEvents="box-none" className="absolute inset-x-3 z-[100]" style={{ top }}>
      <Toast
        message={
          notice.phase === "failed"
            ? gt`Download failed`
            : notice.phase === "saved"
              ? gt`On this device`
              : gt`Downloading…`
        }
        description={notice.reason ?? notice.name}
        singleLine
        tone={
          notice.phase === "failed" ? "danger" : notice.phase === "saved" ? "success" : "default"
        }
        onDismiss={() => showDownloadNotice(null)}
      />
    </View>
  );
}
