import { createId } from "../../shared/environment.js";
import { CloseOutlined, FileOutlined } from "@ant-design/icons";
import { Button } from "antd";

export function createAttachments(files, limit) {
  return files.slice(0, limit).map((file) => ({
    id: createId(),
    file,
    previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined,
  }));
}
export function revokeAttachment(attachment) {
  attachment.previewUrl && URL.revokeObjectURL(attachment.previewUrl);
}
function formatFileSize(bytes) {
  return bytes < 1024
    ? `${bytes} B`
    : bytes < 1048576
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1048576).toFixed(1)} MB`;
}
export const Attachments = ({ attachments, onRemove, removeLabel }) =>
  attachments.length ? (
    <div className="attachment-list">
      {attachments.map((attachment) => (
        <div key={attachment.id} className="attachment-chip">
          {attachment.previewUrl ? (
            <img
              className="attachment-thumb"
              src={attachment.previewUrl}
              alt={attachment.file.name}
            />
          ) : (
            <FileOutlined className="attachment-icon" />
          )}
          <div className="attachment-meta">
            <span className="attachment-name" title={attachment.file.name}>
              {attachment.file.name || attachment.file.type || "file"}
            </span>
            <span className="attachment-size">{formatFileSize(attachment.file.size)}</span>
          </div>
          <Button
            className="attachment-remove"
            type="text"
            size="small"
            icon={<CloseOutlined />}
            aria-label={removeLabel}
            title={removeLabel}
            onClick={() => onRemove(attachment.id)}
          />
        </div>
      ))}
    </div>
  ) : null;
