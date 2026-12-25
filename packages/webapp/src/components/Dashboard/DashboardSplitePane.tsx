import * as FF from 'fp-ts/function';
import { debounce } from 'lodash';
import React, { useState, useRef, type CSSProperties } from 'react';
import SplitPane from 'react-split-pane';
import { DashboardMobileNavigation } from './DashboardMobileLayout';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { withDashboard } from '@/containers/Dashboard/withDashboard';

interface DashboardSplitPaneProps {
  sidebarExpended: boolean;
  children?: React.ReactNode;
}

interface SplitPaneWithChildrenProps {
  allowResize?: boolean;
  split?: 'vertical' | 'horizontal';
  minSize?: number | string;
  maxSize?: number | string;
  defaultSize?: number | string;
  size?: number | string;
  onChange?: (size: number) => void;
  className?: string;
  style?: CSSProperties;
  pane1Style?: CSSProperties;
  resizerStyle?: CSSProperties;
  children?: React.ReactNode;
}

const SplitPaneComponent =
  SplitPane as unknown as React.ComponentType<SplitPaneWithChildrenProps>;

function DashboardSplitPane({
  sidebarExpended,
  children,
}: DashboardSplitPaneProps) {
  const isPhone = usePhoneLayout();
  const initialSize = 220;

  const [defaultSize, setDefaultSize] = useState(
    parseInt(localStorage.getItem('dashboard-size') || '', 10) || initialSize,
  );
  const debounceSaveSize = useRef(
    debounce((size: number) => {
      localStorage.setItem('dashboard-size', String(size));
    }, 500),
  );
  const handleChange = (size: number) => {
    debounceSaveSize.current(size);
    setDefaultSize(size);
  };
  const [sidebar, content] = React.Children.toArray(children);
  const width = isPhone ? 0 : sidebarExpended ? defaultSize : 50;
  const hidden = isPhone ? { display: 'none' } : undefined;

  return (
    <div
      className={
        isPhone
          ? 'dashboard-layout__main mobile-dashboard'
          : 'dashboard-layout__main'
      }
    >
      {isPhone && (
        <DashboardMobileNavigation>{sidebar}</DashboardMobileNavigation>
      )}
      {/* Keep the same content pane mounted when switching navigation modes. */}
      <SplitPaneComponent
        allowResize={!isPhone && sidebarExpended}
        pane1Style={hidden}
        resizerStyle={hidden}
        split="vertical"
        minSize={180}
        maxSize={300}
        defaultSize={width}
        size={width}
        onChange={handleChange}
        className={isPhone ? 'mobile-dashboard__content' : 'primary'}
        style={
          {
            '--main-sidebar-width': `${width}px`,
          } as CSSProperties
        }
      >
        {/* SplitPane removes null children, so reserve the first slot on phones. */}
        {isPhone ? <></> : sidebar}
        {content}
      </SplitPaneComponent>
    </div>
  );
}

export default FF.pipe(
  DashboardSplitPane,
  withDashboard(({ sidebarExpended }) => ({ sidebarExpended })),
);
