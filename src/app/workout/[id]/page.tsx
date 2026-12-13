import { WorkoutSession } from "@/components/workout/WorkoutSession";

export default async function WorkoutPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WorkoutSession sessionId={id} />;
}
