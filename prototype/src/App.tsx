import { useEffect, useRef, useState } from 'react';
import { IconButton, Layer, Tab, TabList, TabPanel, TabPanels, Tabs, Theme } from '@carbon/react';
import { Information, SidePanelClose, SidePanelOpen } from '@carbon/icons-react';
import { Stage } from './ui/Stage';
import { ArtworkPanel } from './ui/ArtworkPanel';
import { MotionPanel } from './ui/MotionPanel';
import { LookPanel } from './ui/LookPanel';
import { ExportPanel } from './ui/ExportPanel';
import { CameraControl } from './ui/CameraControl';
import { BackgroundControl } from './ui/BackgroundControl';
import { Welcome, welcomeDismissed } from './ui/Welcome';
import { nav, useNav } from './ui/nav';
import { useStudio } from './ui/useStudio';

export function App() {
  const [panelOpen, setPanelOpen] = useState(true);
  const tab = useNav((s) => s.tab);
  // The light preview backdrop switches the whole studio chrome to Carbon's white theme.
  const uiTheme = useStudio((s) => (s.params.look.background === 'light' ? 'white' : 'g100'));
  useEffect(() => {
    document.documentElement.setAttribute('data-carbon-theme', uiTheme);
  }, [uiTheme]);
  const [welcomeOpen, setWelcomeOpen] = useState(() => !welcomeDismissed());
  const aboutButtonRef = useRef<HTMLButtonElement>(null);

  function openWelcome() {
    setWelcomeOpen(true);
  }

  function closeWelcome() {
    setWelcomeOpen(false);
    // Return focus to the about button
    setTimeout(() => aboutButtonRef.current?.focus(), 0);
  }

  return (
    <Theme theme={uiTheme} className="app">
      {/* Welcome interstitial sits outside app__content so inert targets only the studio */}
      <Welcome open={welcomeOpen} onClose={closeWelcome} />

      {/* Main studio content — marked inert while welcome is open */}
      <div className="app__content" style={{ display: 'contents' }}>
        <main className="app__stage">
          <Stage />
        </main>

        {/* Chrome: panel toggle, camera view, background and about button stacked */}
        <div className="app__chrome">
          <IconButton
            kind="ghost"
            size="md"
            label={panelOpen ? 'Hide panel' : 'Show panel'}
            align="left"
            aria-expanded={panelOpen}
            aria-controls="side-panel"
            onClick={() => setPanelOpen((v) => !v)}
          >
            {panelOpen ? <SidePanelClose /> : <SidePanelOpen />}
          </IconButton>
          <CameraControl />
          <BackgroundControl />
          <IconButton
            kind="ghost"
            size="md"
            label="About this tool"
            align="left"
            onClick={openWelcome}
            ref={aboutButtonRef}
          >
            <Information />
          </IconButton>
        </div>

        <Layer as="aside" withBackground id="side-panel" className="app__panel" aria-label="Controls" hidden={!panelOpen}>
          <Tabs selectedIndex={tab} onChange={({ selectedIndex }) => nav.setTab(selectedIndex)}>
            <TabList aria-label="Studio sections" contained fullWidth>
              <Tab>Artwork</Tab>
              <Tab>Look</Tab>
              <Tab>Motion</Tab>
              <Tab>Export</Tab>
            </TabList>
            <TabPanels>
              <TabPanel><ArtworkPanel /></TabPanel>
              <TabPanel><LookPanel /></TabPanel>
              <TabPanel><MotionPanel /></TabPanel>
              <TabPanel><ExportPanel /></TabPanel>
            </TabPanels>
          </Tabs>
        </Layer>
      </div>
    </Theme>
  );
}
