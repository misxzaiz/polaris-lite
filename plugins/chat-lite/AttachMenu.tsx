/**
 * AttachMenu：附件上拉抽屉（P1 入口改造，2026-11-29）。
 *  按钮点击展开四入口：拍照 / 相册图片 / 文件 / 指定位置。
 * portal 到 body、absolute 贴输入条上方（宿主 .shell-input overflow:hidden 会裁内联面板——
 * 与 ContextMeter/工作目录浮层同一条教训）。不引 fixed（插件 CSS 门禁禁 fixed）。
 *
 * 拍照：getUserMedia video 截帧 → canvas.toBlob → File → 走 addFiles 统一校验管道。
 * 指定位置：文本框输本地路径——只接受 media/inbox 之外的常驻文件路径没必要拦，
 * 浏览器沙箱读不到任意路径，此处仅作为「粘贴路径给 AI 自己用 files 工具读」的快捷方式：
 * 把路径当纯文本插入输入框（AI 拿路径后走 files/look 工具链，与本收件箱方案同一条路）。
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CameraIcon, ImageIcon, PaperclipIcon, FolderIcon } from './icons';

export interface AttachMenuPos { left: number; bottom: number; width: number; }

interface Props {
  pos: AttachMenuPos;
  disabled?: boolean;
  onPickImages: () => void;
  onPickFiles: () => void;
  onShot: (file: File) => void;
  onInsertPath: (path: string) => void;
  onClose: () => void;
}

export function AttachMenu({ pos, disabled, onPickImages, onPickFiles, onShot, onInsertPath, onClose }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'menu' | 'camera' | 'path'>('menu');
  const [camErr, setCamErr] = useState('');
  const [pathText, setPathText] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);

  // 相机模式：申请摄像头，组件卸载/退出时停流
  useEffect(() => {
    if (mode !== 'camera') return;
    let alive = true;
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then((st) => {
        if (!alive) { st.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = st;
        if (videoRef.current) { videoRef.current.srcObject = st; void videoRef.current.play(); }
      })
      .catch(() => setCamErr('无法访问摄像头（需要 HTTPS 或 localhost，且须授权）'));
    return () => {
      alive = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [mode]);

  // 点外关闭（对齐工作目录浮层：无遮罩，不挡消息流滚动）
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  // Esc 关闭；路径模式下 Esc 先回菜单不直接关
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (mode === 'menu') onClose();
      else setMode('menu');
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [mode, onClose]);

  const stopCam = () => { streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null; };

  const shot = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')?.drawImage(v, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const ext = blob.type === 'image/jpeg' ? 'jpg' : 'png';
      onShot(new File([blob], `拍照_${Date.now()}.${ext}`, { type: blob.type }));
      stopCam();
      onClose();
    }, 'image/jpeg', 0.9);
  };

  return createPortal(
    <div
      ref={rootRef}
      className="chat-ws-pop chat-attach-menu"
      role="dialog"
      aria-label="添加附件"
      style={{ left: pos.left, bottom: pos.bottom, width: pos.width }}
    >
      {mode === 'menu' && (
        <div className="chat-attach-menu-list">
          <button className="chat-attach-menu-item" onClick={() => setMode('camera')} disabled={disabled}>
            <CameraIcon />拍照
          </button>
          <button className="chat-attach-menu-item" onClick={() => { onPickImages(); onClose(); }}>
            <ImageIcon />相册图片
          </button>
          <button className="chat-attach-menu-item" onClick={() => { onPickFiles(); onClose(); }}>
            <PaperclipIcon />选择文件
          </button>
          <button className="chat-attach-menu-item" onClick={() => { setMode('path'); setTimeout(() => pathInputRef.current?.focus(), 0); }}>
            <FolderIcon />指定位置（路径）
          </button>
        </div>
      )}
      {mode === 'camera' && (
        <div className="chat-attach-camera">
          {camErr ? <div className="chat-attach-camera-err">{camErr}</div> : <video ref={videoRef} playsInline muted className="chat-attach-camera-video" />}
          <div className="chat-attach-camera-bar">
            <button className="chat-attach-menu-item" onClick={() => { stopCam(); setMode('menu'); }}>返回</button>
            <button className="chat-attach-shot" onClick={shot} disabled={!!camErr}>拍摄</button>
          </div>
        </div>
      )}
      {mode === 'path' && (
        <div className="chat-attach-path">
          <div className="chat-attach-path-tip">输入电脑上的文件/文件夹路径，将作为文本插入消息——AI 会用 files/look 工具自行读取</div>
          <input
            ref={pathInputRef}
            className="chat-attach-path-input"
            value={pathText}
            placeholder="如 D:\docs\report.pdf 或 D:\space\photos"
            onChange={(e) => setPathText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && pathText.trim()) { onInsertPath(pathText.trim()); onClose(); }
            }}
          />
          <div className="chat-attach-camera-bar">
            <button className="chat-attach-menu-item" onClick={() => setMode('menu')}>返回</button>
            <button className="chat-attach-shot" disabled={!pathText.trim()} onClick={() => { onInsertPath(pathText.trim()); onClose(); }}>插入</button>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
