import React from 'react';
import {Composition} from 'remotion';
import {CinematicMapSequence} from './CinematicMapSequence';

const FPS = 60;
const DURATION_SECONDS = 16;

export const RemotionRoot: React.FC = () => {
	return (
		<>
			<Composition
				id="CinematicMapSequence"
				component={CinematicMapSequence}
				durationInFrames={FPS * DURATION_SECONDS}
				fps={FPS}
				width={1080}
				height={1920}
			/>
		</>
	);
};
